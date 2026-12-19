// Outcome helpers: escalate, ask, reply + status, always act-then-confirm-then-tell.
import { scrub } from "./tools.js";

export const chan = (app) => String(app.config.channel).replace(/^#+/, "");
const clip = (s, n) => (String(s).length > n ? String(s).slice(0, n - 1) + "…" : String(s));

/** Reply (once) then set status (once, only if different). Returns false when the ticket takes no reply. */
export async function replyAndStatus(app, tk, action, text, status, ctx) {
  if (tk.merged_into) return false; // BR-9: a merged ticket takes no reply
  const r = await app.tools.act("helpdesk_reply", { ticket_id: tk.id, text: clip(scrub(text), 2000) }, [tk.id, action, "reply"], ctx);
  if (!r.ok) return false; // e.g. ticket_merged: say nothing more
  // Always set the status explicitly after the reply (FR-16); the business key keeps it to once per action.
  const s = await app.tools.act("helpdesk_set_status", { ticket_id: tk.id, status }, [tk.id, action, "status"], ctx);
  if (s.ok) app.db.put(`status:${tk.id}`, status);
  return true;
}

export function finish(app, tk, response, extra = {}) {
  const body = { status: "handled", summary: clip(response, 1900) };
  app.db.put(`ticket:${tk.id}`, { phase: "done", response: body, ...extra });
  return body;
}

/** Escalation: team chat summary + customer reply that a human will follow up + pending. */
export async function escalate(app, tk, { action = "escalate", reason, rules, customerText, share = true }) {
  const ctx = { at: app.at, ref: tk.id, rule: rules };
  const excerpt = share && tk.text ? ` Customer wrote: "${clip(tk.text.replace(/\s+/g, " "), 300)}"` : "";
  const text = `Ticket ${tk.id}${tk.order_id ? ` (order ${tk.order_id})` : ""} needs a human: ${reason}.${excerpt} [${rules}]`;
  const post = await app.tools.act("teamchat_post", { channel: chan(app), text: clip(scrub(text), 2000) }, [tk.id, action, "post"], ctx);
  const cust = customerText ?? "Thank you for getting in touch. A member of our team will follow up with you personally as soon as possible.";
  await replyAndStatus(app, tk, action, cust, "pending", ctx);
  const posted = post.ok ? "escalated to team chat" : `team chat post refused (${post.code})`;
  return finish(app, tk, `Ticket ${tk.id}: ${reason}; ${posted}, customer told a human will follow up, status pending (${rules}).`, { escalated: true });
}

/** Ask the customer for details: reply + pending, no action. */
export async function ask(app, tk, { action = "ask", reason, rules, text }) {
  const ctx = { at: app.at, ref: tk.id, rule: rules };
  await replyAndStatus(app, tk, action, text, "pending", ctx);
  return finish(app, tk, `Ticket ${tk.id}: ${reason}; no change made, customer asked for details, status pending (${rules}).`);
}
