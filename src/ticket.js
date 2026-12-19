// ticket.created workflow (WF-1): read, de-duplicate, verify ownership, classify, act or escalate.
import { withLock } from "./db.js";
import { normTicket, normOrder, normSub, normCutoffs, idList } from "./normalize.js";
import { classify } from "./classify.js";
import { escalate, finish } from "./flow.js";
import { runIntent } from "./actions.js";
import { checkPolicies } from "./policy.js";
import { noteSub } from "./report.js";

const ACTIONABLE = ["skip", "pause", "cancel", "address", "swap"];
const OPEN = new Set(["", "open", "new", "pending"]);
const cmpId = (a, b) => a.localeCompare(b, "en", { numeric: true });

function older(a, b) {
  const ta = Date.parse(a.created_at), tb = Date.parse(b.created_at);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return ta - tb;
  return cmpId(a.id, b.id);
}

const sameRequest = (a, b) => (a.length === 0 && b.length === 0) || a.some((i) => b.includes(i));

async function dedupe(app, tk, orderId, cls) {
  if (!orderId) return { primary: tk, merged: [] };
  // FR-11: search by order id and by customer id; a duplicate is the same customer, same order, same request.
  const ids = new Set(idList(await app.tools.read("helpdesk_search", { query: orderId })));
  if (tk.customer) for (const x of idList(await app.tools.read("helpdesk_search", { query: tk.customer }))) ids.add(x);
  const cands = [tk];
  for (const id of ids) {
    if (id === tk.id) continue;
    const raw = await app.tools.read("helpdesk_get_ticket", { ticket_id: id });
    if (!raw) continue;
    const o = normTicket(raw, id);
    // An already answered (solved) original still carries the response; only closed or merged tickets are skipped.
    const same = o.customer === tk.customer && (o.order_id || orderId) === orderId && !o.merged_into
      && (OPEN.has(o.status) || o.status === "solved") && sameRequest(classify(o.text).intents, cls.intents);
    if (same) cands.push(o);
  }
  cands.sort(older);
  return { primary: cands[0], merged: cands.slice(1).filter((t) => t.id !== tk.id) };
}

export async function handleTicketCreated(app, d) {
  const id = String(d.payload?.ticket_id ?? "").trim();
  if (!id) return { status: "rejected", summary: "ticket.created needs payload.ticket_id; nothing changed." };
  return withLock(`ticket:${id}`, async () => {
    const stored = app.db.get(`ticket:${id}`);
    if (stored?.phase === "done") return stored.response;
    return process(app, id, d);
  });
}

async function process(app, id, d) {
  const raw = await app.tools.read("helpdesk_get_ticket", { ticket_id: id });
  if (!raw) return { status: "handled", summary: `Ticket ${id} not found; nothing done.` };
  const tk = normTicket(raw, id);
  if (tk.merged_into) return finish(app, tk, `Ticket ${id} is merged into ${tk.merged_into}; no reply or action (BR-9, FR-11).`);
  if (tk.status === "solved" || tk.status === "closed") return finish(app, tk, `Ticket ${id} is already ${tk.status}; nothing to do (NFR-1).`);
  const orderId = tk.order_id || String(d.payload?.order_id ?? "").trim();
  tk.order_id = orderId;
  const cls = classify(tk.text);

  const { primary, merged } = await dedupe(app, tk, orderId, cls);
  const ctx = { at: app.at, ref: id, rule: "FR-11, BR-9" };
  if (primary.id !== tk.id) {
    await app.tools.act("helpdesk_merge", { ticket_id: tk.id, into_ticket_id: primary.id }, [tk.id, "merge", primary.id], ctx);
    return finish(app, tk, `Ticket ${id} is a duplicate and was merged into the older ticket ${primary.id}; no reply sent on it (FR-11, BR-9).`);
  }
  for (const dup of merged) await app.tools.act("helpdesk_merge", { ticket_id: dup.id, into_ticket_id: tk.id }, [dup.id, "merge", tk.id], ctx);

  if (cls.safety || cls.legal || cls.angry) {
    const why = cls.safety ? "possible allergic or safety reaction" : cls.legal ? "legal threat" : "customer is angry";
    return escalate(app, tk, { rules: "FR-13, AC-19, BR-10", reason: why });
  }
  const acts = cls.intents.filter((i) => ACTIONABLE.includes(i));
  const complaints = cls.intents.filter((i) => !ACTIONABLE.includes(i));
  if (cls.intents.length === 0) return escalate(app, tk, { rules: "FR-13, FR-12, BR-10", reason: "the request is unclear or not covered by the rules; no action taken" });
  if (cls.intents.length > 1) return escalate(app, tk, { action: "conflict", rules: "FR-12, FR-13",
    reason: `conflicting requests (${cls.intents.join(" + ")}); nothing irreversible done`,
    customerText: "Thank you for your message. It contains more than one request, so we haven't changed anything yet. A member of our team will follow up; please also tell us which single change you would like." });
  if (complaints.length) {
    if (app.handlers?.complaint) return app.handlers.complaint(app, tk, cls);
    return escalate(app, tk, { rules: "FR-6, FR-13", reason: `${complaints[0]} item claim needs staff review` });
  }
  return gatherAndAct(app, tk, cls, acts[0], d);
}

const SUB_ID = /\b(sub[-_#]?[a-z0-9_-]*\d[a-z0-9_-]*)\b/gi;

/** A-3: the subscription is found via the ticket, the order, the text, or the customer's other orders. */
async function findSubscription(app, tk, order, d) {
  const tried = new Set();
  const tryId = async (sid) => {
    sid = String(sid ?? "").trim();
    if (!sid || tried.has(sid)) return null;
    tried.add(sid);
    const raw = await app.tools.read("orders_get_subscription", { subscription_id: sid });
    return raw ? normSub(raw, sid) : null;
  };
  const direct = [order.subscription_id, tk.subscription_id, d.payload?.subscription_id,
    ...[...String(tk.text ?? "").matchAll(SUB_ID)].map((m) => m[1])];
  for (const sid of direct) { const s = await tryId(sid); if (s) return s; }
  if (!tk.customer) return null;
  const res = await app.tools.read("orders_search", { customer: tk.customer });
  const ids = idList(res, "orders").filter((x) => x !== order.id).slice(0, 5);
  const found = new Map();
  for (const oid of ids) {
    const raw = await app.tools.read("orders_get", { order_id: oid });
    const o = raw ? normOrder(raw, oid) : null;
    if (o?.subscription_id && o.customer === tk.customer && !found.has(o.subscription_id)) found.set(o.subscription_id, true);
  }
  if (found.size !== 1) return null; // not unique: escalate rather than guess
  return tryId([...found.keys()][0]);
}

async function gatherAndAct(app, tk, cls, intent, d) {
  if (!tk.order_id) return escalate(app, tk, { rules: "FR-2, BR-8", reason: "no order is linked to the ticket" });
  const orderRaw = await app.tools.read("orders_get", { order_id: tk.order_id });
  if (!orderRaw) return escalate(app, tk, { rules: "FR-2", reason: "the order could not be found" });
  const order = normOrder(orderRaw, tk.order_id);
  if (!tk.customer || !order.customer || tk.customer !== order.customer) {
    return escalate(app, tk, { action: "mismatch", rules: "BR-8, SEC-3, SEC-4", share: false,
      reason: "the order does not belong to the ticket's customer (or ownership cannot be verified); no change made" });
  }
  await app.tools.read("payments_get", { order_id: tk.order_id });
  const sub = await findSubscription(app, tk, order, d);
  if (sub) noteSub(app, sub.id);
  if (sub && sub.customer && sub.customer !== tk.customer) {
    return escalate(app, tk, { action: "mismatch", rules: "BR-8, SEC-3, SEC-4", share: false,
      reason: "the subscription does not belong to the ticket's customer; no change made" });
  }
  if (!sub && intent !== "address") return escalate(app, tk, { rules: "FR-2, A-3", reason: "the subscription could not be located uniquely" });
  const cutRaw = await app.tools.read("kitchen_get_cutoffs", {});
  const cfg = cutRaw ? normCutoffs(cutRaw) : { tz: "", byDay: {} };
  if (!cfg.tz || !Object.keys(cfg.byDay).length) return escalate(app, tk, { rules: "NFR-3, BR-3", reason: "packing cutoffs are unavailable" });
  await checkPolicies(app, cfg);
  return runIntent(app, { tk, order, sub, cfg, cls, nowMs: app.nowMs }, intent);
}
