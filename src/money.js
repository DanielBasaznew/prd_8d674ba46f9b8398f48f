// Missing / spoiled item claims (FR-6, BR-7, BR-4, BR-1, BR-5, BR-6, BR-11): ask, escalate, or request approval.
import { normOrder, normPayments, unwrap } from "./normalize.js";
import { escalate, ask, replyAndStatus, chan } from "./flow.js";
import { affectedItems } from "./items.js";

export const eur = (minor) => `€${Math.trunc(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;

/** Remaining refundable amount in minor units: the lower of remaining and paid - refunded - credited. */
export function remainingOf(res) {
  const p = normPayments(res ?? {});
  const calc = p.paid !== null ? p.paid - (p.refunded ?? 0) - (p.credited ?? 0) : null;
  const vals = [p.remaining, calc].filter((v) => v !== null);
  return vals.length ? Math.max(0, Math.min(...vals)) : null;
}

export const idOf = (res, ...keys) => {
  const r = res && typeof res === "object" ? res : {};
  for (const k of keys) { const w = r[k.split("_")[0]]; const v = r[k] ?? w?.[k] ?? w?.id; if (v !== undefined && v !== null && v !== "" && typeof v !== "object") return String(v); }
  return "";
};

const ASK = "Thanks for letting us know, and sorry about that. So we can look into it, could you tell us which item was missing or spoiled and your order number? We haven't made any changes yet.";

export async function handleComplaint(app, tk, cls) {
  const kind = cls.intents.includes("spoiled") ? "spoiled" : "missing";
  let orderId = tk.order_id;
  if (!orderId && tk.customer) {
    const ids = (await app.tools.read("orders_search", { customer: tk.customer }))?.orders ?? [];
    if (Array.isArray(ids) && ids.length === 1) orderId = String(ids[0]?.id ?? ids[0]?.order_id ?? ids[0]);
  }
  if (!orderId) return ask(app, tk, { action: "claim_ask", rules: "FR-6, BR-7", reason: `${kind} item claim without a resolvable order`, text: ASK });
  const raw = await app.tools.read("orders_get", { order_id: orderId });
  if (!raw) return ask(app, tk, { action: "claim_ask", rules: "FR-6, BR-7", reason: `order ${orderId} could not be found`, text: ASK });
  const order = normOrder(raw, orderId);
  tk.order_id = orderId;
  if (!tk.customer || !order.customer || tk.customer !== order.customer) {
    return escalate(app, tk, { action: "mismatch", rules: "BR-8, SEC-3, SEC-4", share: false,
      reason: "the order does not belong to the ticket's customer (or ownership cannot be verified); no payout" });
  }
  if (order.final_sale || order.gift_card) {
    return escalate(app, tk, { action: "claim_excluded", rules: "BR-4, FR-13, AC-15",
      reason: `${order.gift_card ? "gift-card" : "final-sale"} order: no automatic refund, credit or approval request` });
  }
  const found = affectedItems(tk.text, order);
  if (!found.named) return ask(app, tk, { action: "claim_ask", rules: "FR-6, BR-7", reason: `${kind} claim does not identify the item`, text: ASK });
  const pay = await app.tools.read("payments_get", { order_id: orderId });
  const remaining = remainingOf(pay);
  const prices = found.items.map((i) => i.price);
  const amount = found.items.length && prices.every((p) => p !== null && p > 0) ? prices.reduce((a, b) => a + b, 0) : null;
  const stop = (why) => escalate(app, tk, { action: "claim_escalate", rules: "BR-1, BR-5, BR-11, FR-13", reason: why });
  if (remaining === null) return stop("the payment record could not be read, so no amount can be approved");
  if (remaining === 0) return stop("nothing remains to refund on this order (remaining 0)");
  if (amount === null) return stop("the price of the affected item is unknown, so no amount can be set");
  if (amount > remaining) return stop(`the item price ${eur(amount)} exceeds the remaining ${eur(remaining)}; no oversize payout requested`);
  return requestApproval(app, tk, { orderId, amount, kind, remaining, names: found.items.map((i) => i.name) });
}

async function requestApproval(app, tk, { orderId, amount, kind, remaining, names }) {
  const reason = `Customer reports ${kind} item (${names.join(", ")}) on order ${orderId}; card refund of ${eur(amount)} (remaining ${eur(remaining)}) [BR-6, BR-11]`;
  const ctx = { at: app.at, ref: tk.id, rule: "FR-6, BR-6" };
  const r = await app.tools.act("teamchat_request_approval", { channel: chan(app), subject: tk.id, amount, reason }, [tk.id, "approval", orderId], ctx);
  const aid = idOf(r.result, "approval_id", "id") || `ticket:${tk.id}`;
  if (!r.ok) return escalate(app, tk, { action: "approval_refused", rules: "BR-6, FR-13", reason: `the approval request was refused (${r.code})` });
  const rec = { approval_id: aid, ticket_id: tk.id, order_id: orderId, amount, kind: "refund", reason, state: "pending" };
  app.db.put(`approval:${aid}`, rec);
  app.db.put(`approval_subject:${tk.id}`, aid);
  await replyAndStatus(app, tk, "approval_wait", "Thanks for letting us know, and sorry about that. We're reviewing your claim and will update you as soon as it has been decided. Nothing has been paid yet.", "pending", ctx);
  const body = { status: "deferred", summary: `Ticket ${tk.id}: ${kind} claim on order ${orderId}; approval ${aid} requested for ${eur(amount)}, nothing paid, ticket pending (FR-6, BR-6, BR-11).` };
  app.db.put(`ticket:${tk.id}`, { phase: "done", response: body });
  return body;
}

export { unwrap };
