// approval.decided and refund.settled (FR-7, FR-8, BR-1, BR-2, BR-5, NFR-1): money moves once, only after approval.
import { withLock } from "./db.js";
import { minor, unwrap, idList, normTicket } from "./normalize.js";
import { escalate, replyAndStatus, chan } from "./flow.js";
import { eur, remainingOf, idOf } from "./money.js";

const done = (summary) => ({ status: "handled", summary });

async function confirm(app, id) {
  const raw = await app.tools.read("teamchat_get_approval", { approval_id: id });
  if (!raw) return null;
  const a = unwrap(raw, "approval");
  return String(a.status ?? a.decision ?? "").toLowerCase();
}

export async function approvalHandler(app, d) {
  const id = String(d.payload.approval_id).trim();
  return withLock(`approval:${id}`, async () => {
    let rec = app.db.get(`approval:${id}`);
    if (!rec && d.payload.subject) {
      const alt = app.db.get(`approval_subject:${d.payload.subject}`);
      if (alt) rec = app.db.get(`approval:${alt}`);
    }
    if (!rec) return done(`Approval ${id} has no pending record here; nothing paid (FR-7).`);
    if (rec.state === "done") return done(`Approval ${id} was already processed; nothing repeated (FR-7, NFR-1).`);
    let decision = String(d.payload.decision ?? "").toLowerCase();
    if (!["approved", "rejected"].includes(decision) || (d.payload.subject && d.payload.subject !== rec.ticket_id)) {
      const st = await confirm(app, id);
      if (!["approved", "rejected"].includes(st)) return done(`Approval ${id} is not decided (${st || "unknown"}); nothing paid (FR-7).`);
      decision = st;
    }
    const tk = { id: rec.ticket_id, order_id: rec.order_id, text: "" };
    if (rec.state === "pending") app.db.put(`approval:${id}`, { ...rec, state: "processing", decision });
    return decision === "rejected" ? reject(app, id, rec, tk) : pay(app, id, rec, tk, d);
  });
}

async function reject(app, id, rec, tk) {
  const r = await escalate(app, tk, { action: `approval_rejected:${id}`, rules: "FR-7, FR-13, AC-10",
    reason: `approval ${id} was rejected; nothing paid`,
    customerText: "Thank you for your patience. After review we are unable to process a refund for this claim at this time. A member of our team will follow up with you personally." });
  app.db.put(`approval:${id}`, { ...rec, state: "done", decision: "rejected" });
  return r;
}

async function pay(app, id, rec, tk, d) {
  const ctx = { at: app.at, ref: tk.id, rule: "FR-7, BR-1, BR-2" };
  const approved = minor(d.payload.amount) ?? rec.amount;
  const remaining = remainingOf(await app.tools.read("payments_get", { order_id: rec.order_id }));
  const finishWith = (state, out) => { app.db.put(`approval:${id}`, { ...rec, state, decision: "approved" }); return out; };
  const stop = async (why) => finishWith("done", await escalate(app, tk, { action: `pay_escalate:${id}`, rules: "BR-1, BR-5, FR-7, FR-13", reason: why }));
  if (!(approved > 0)) return stop(`approved amount ${approved} is not payable`);
  if (!remaining) return stop("nothing remains to pay on the order; no payout made");
  // BR-1, BR-5, AC-11: never pay above what remains (paid - refunded - credited); cap and escalate the case.
  const amount = Math.min(approved, remaining);
  const args = { order_id: rec.order_id, amount, reason: `Approved ${rec.kind} for ticket ${tk.id} (approval ${id})` };
  const credit = rec.kind === "credit";
  const r = await app.tools.act(credit ? "payments_issue_credit" : "payments_refund", args, [id, "pay"], ctx);
  if (!r.ok) return stop(`the payment was refused (${r.code}); not retried with the same amount`);
  if (approved > remaining) {
    // The approved amount could not be paid in full: escalate (team chat + customer told + pending), claim only what was paid.
    const out = await escalate(app, tk, { action: `capped:${id}`, rules: "BR-1, BR-5, AC-11, FR-13",
      reason: `approval ${id} approved ${eur(approved)} but only ${eur(remaining)} remained on order ${rec.order_id}; refunded ${eur(amount)} only, no oversize payout`,
      customerText: `Thank you for your patience. We have refunded ${eur(amount)} to your card, which is the most that remains refundable on this order. A member of our team will follow up with you about the rest.` });
    const rid = idOf(r.result, "refund_id", "id");
    const map = { ticket_id: tk.id, order_id: rec.order_id, amount };
    if (!credit && rid) app.db.put(`refund:${rid}`, map);
    if (!credit) app.db.put(`refund_order:${rec.order_id}`, map);
    return finishWith("done", { status: "handled", summary: `Approval ${id}: ${credit ? "store credit" : "card refund"} capped at the remaining ${eur(amount)} (approved ${eur(approved)}); ${out.summary}` });
  }
  if (credit) {
    await replyAndStatus(app, tk, `credit:${id}`, `We've added ${eur(amount)} of store credit to your account (it is store credit, not a cash refund).`, "solved", ctx);
  } else {
    const rid = idOf(r.result, "refund_id", "id");
    const map = { ticket_id: tk.id, order_id: rec.order_id, amount };
    if (rid) app.db.put(`refund:${rid}`, map);
    app.db.put(`refund_order:${rec.order_id}`, map);
  }
  return finishWith("done", done(`Approval ${id}: approved, ${credit ? "store credit" : "card refund"} of ${eur(amount)} made once on ticket ${tk.id}${approved > remaining ? " (capped at remaining)" : ""} (FR-7, BR-1, BR-2).`));
}

/** The relevant ticket for a settled refund we hold no record of: the open ticket on that order (not merged/closed). */
async function ticketForOrder(app, orderId) {
  if (!orderId) return null;
  const ids = idList(await app.tools.read("helpdesk_search", { query: orderId }));
  const cands = [];
  for (const tid of ids) {
    const raw = await app.tools.read("helpdesk_get_ticket", { ticket_id: tid });
    if (!raw) continue;
    const t = normTicket(raw, tid);
    if (t.merged_into || t.status === "closed" || (t.order_id && t.order_id !== orderId)) continue;
    cands.push(t);
  }
  if (!cands.length) return null;
  const rank = (t) => (t.status === "pending" ? 0 : t.status === "solved" ? 2 : 1);
  cands.sort((a, b) => rank(a) - rank(b) || String(b.created_at).localeCompare(String(a.created_at)));
  return { ticket_id: cands[0].id, order_id: orderId, amount: null };
}

export async function refundSettledHandler(app, d) {
  const id = String(d.payload.refund_id).trim();
  return withLock(`refund:${id}`, async () => {
    if (app.db.get(`settled:${id}`)) return done(`Refund ${id} settlement was already handled; nothing sent (FR-8).`);
    const orderId = String(d.payload.order_id ?? "").trim();
    const map = app.db.get(`refund:${id}`) ?? app.db.get(`refund_order:${orderId}`) ?? await ticketForOrder(app, orderId);
    if (!map) {
      app.db.put(`settled:${id}`, { unknown: true });
      return done(`Refund ${id} has no known ticket; recorded, nothing sent (FR-8).`);
    }
    const amount = minor(d.payload.amount) ?? map.amount ?? null;
    const tk = { id: map.ticket_id, order_id: map.order_id };
    const ctx = { at: app.at, ref: tk.id, rule: "FR-8" };
    const what = amount !== null && amount > 0 ? `your refund of ${eur(amount)}` : "your refund";
    const sent = await replyAndStatus(app, tk, `settled:${id}`, `Good news: ${what} has settled and should appear on your card shortly. Thank you for your patience.`, "solved", ctx);
    app.db.put(`settled:${id}`, { ticket_id: tk.id, amount, sent });
    if (!sent) return done(`Refund ${id} settled, but ticket ${tk.id} takes no reply; nothing sent (FR-8, BR-9).`);
    return done(`Refund ${id} of ${amount !== null ? eur(amount) : "unknown amount"} settled; customer told once on ticket ${tk.id}, status solved (FR-8, C-3).`);
  });
}
