// Skip / pause / cancel / address / swap with cutoff, ownership and allergen rules computed in code.
import { localParts, nextDelivery, cutoffFor, isoWeek, dateInWeek, addDays, cmpDate, dow } from "./time.js";
import { skipTarget, pauseUntil, newAddress, newMeal } from "./extract.js";
import { escalate, ask, finish, replyAndStatus } from "./flow.js";
import { norm } from "./classify.js";
import { noteSkip } from "./report.js";

const RULE = { skip: "FR-3, BR-3", pause: "FR-3, BR-3", cancel: "FR-3, BR-3", address: "FR-4, BR-3", swap: "FR-5, BR-3" };

function deliveryDate(c, intent) {
  const { order, sub, cfg, nowMs } = c;
  if (intent === "address" && /^\d{4}-\d{2}-\d{2}/.test(order.delivered_at)) {
    const [y, mo, d] = order.delivered_at.slice(0, 10).split("-").map(Number);
    return { y, mo, d };
  }
  if (!sub || sub.delivery_day === null) return null;
  const base = nextDelivery(nowMs, cfg.tz, sub.delivery_day);
  if (intent === "skip" || intent === "pause") {
    const t = skipTarget(c.cls.text);
    if (t.week) return dateInWeek(t.week, sub.delivery_day);
    if (t.rel !== undefined) {
      const p = localParts(nowMs, cfg.tz);
      return dateInWeek(isoWeek(addDays({ y: p.y, mo: p.mo, d: p.d }, 7 * t.rel)), sub.delivery_day);
    }
    return addDays(base, 7 * t.offset);
  }
  return base;
}

async function late(app, c, intent, date) {
  const { tk } = c;
  const next = isoWeek(addDays(date, 7));
  const what = { skip: "skip", pause: "pause", cancel: "cancellation", address: "address change", swap: "meal swap" }[intent];
  return escalate(app, tk, { action: `${intent}_late`, rules: RULE[intent],
    reason: `${what} request arrived at or after the packing cutoff for the ${isoWeek(date)} delivery, so no change was made`,
    customerText: `Thank you for your message. Unfortunately the packing cutoff for your upcoming delivery has passed, so we can't make this ${what} for that box. We have not changed anything. A member of our team will follow up with you, and we can look at applying it from the following week (${next}).` });
}

const unsafeMeal = (sub, meal) => {
  const known = sub.meals.find((m) => norm(m.name) === norm(meal));
  if (!known || !known.allergens) return "allergen data for the requested meal is unknown";
  const clash = known.allergens.filter((a) => sub.allergens.some((s) => a.includes(s) || s.includes(a)));
  return clash.length ? "the requested meal conflicts with the subscription allergens" : null;
};

export async function runIntent(app, c, intent) {
  const { tk, order, sub, nowMs } = c;
  const date = deliveryDate(c, intent);
  if (!date) return escalate(app, tk, { rules: "FR-2, A-3", reason: "the delivery day could not be determined" });
  const cutoff = cutoffFor(c.cfg, date);
  if (cutoff === null) return escalate(app, tk, { rules: "FR-3, NFR-3", reason: "no packing cutoff known for the delivery day" });
  const today = localParts(nowMs, c.cfg.tz);
  const past = cmpDate(date, { y: today.y, mo: today.mo, d: today.d }) < 0;
  if (past && intent === "address") return late(app, c, intent, date); // the order has already gone out
  if (past) return ask(app, tk, { rules: "FR-3", reason: "the requested week is in the past",
    text: "Thanks for your message. The week you mention has already passed. Could you tell us which upcoming week you mean?" });
  if (nowMs >= cutoff) return late(app, c, intent, date);
  const ctx = { at: app.at, ref: tk.id, rule: RULE[intent] };
  const week = isoWeek(date);
  let r, reply, key;
  if (intent === "skip") {
    r = await app.tools.act("subscription_skip", { subscription_id: sub.id, week }, ["skip", sub.id, week], ctx);
    if (r.ok) noteSkip(app, week, sub.id);
    reply = `We've skipped your box for week ${week}. You won't be charged or sent a delivery for that week.`;
  } else if (intent === "pause") {
    const until = pauseUntil(c.cls.text, week, date, { y: today.y, mo: today.mo, d: today.d });
    if (!until) return ask(app, tk, { rules: "FR-3, FR-12", reason: "the pause end week is unclear",
      text: "Thanks for your message. How long would you like to pause for (for example 'for 2 weeks' or 'until 2026-W20')? We haven't changed anything yet." });
    r = await app.tools.act("subscription_pause", { subscription_id: sub.id, until_week: until }, ["pause", sub.id, until], ctx);
    reply = `Your subscription is paused from week ${week} until week ${until}, when deliveries resume.`; key = until;
  } else if (intent === "cancel") {
    r = await app.tools.act("subscription_cancel", { subscription_id: sub.id }, ["cancel", sub.id], ctx);
    reply = "Your subscription has been cancelled. We're sorry to see you go, and you are welcome back any time.";
  } else if (intent === "address") {
    const address = newAddress(tk.text);
    if (!address) return ask(app, tk, { rules: "FR-4", reason: "no new address found in the request",
      text: "Thanks for your message. Please send the full new delivery address and we will update it. Nothing has been changed yet." });
    if (norm(address) === norm(order.address)) r = { ok: true };
    else r = await app.tools.act("orders_update_address", { order_id: order.id, address }, ["address", order.id, norm(address)], ctx);
    reply = `Your delivery address for order ${order.id} is now: ${address}.`;
  } else {
    const meal = newMeal(tk.text);
    if (!meal) return ask(app, tk, { rules: "FR-5", reason: "the requested meal could not be identified",
      text: "Thanks for your message. Which meal would you like instead? We haven't changed anything yet." });
    if (!sub.allergens_known || sub.allergens.length) {
      const why = !sub.allergens_known ? "allergen data for the subscription is unknown" : unsafeMeal(sub, meal);
      if (why) return escalate(app, tk, { action: "swap_refused", rules: "FR-5, AC-6", reason: `meal swap not made: ${why}`,
        customerText: "Thank you for your message. Because your subscription has allergen notes, we can't change meals automatically unless we can confirm the new meal is safe. We have not changed anything, and a member of our team will follow up with you." });
    }
    r = await app.tools.act("subscription_swap", { subscription_id: sub.id, meal }, ["swap", sub.id, norm(meal)], ctx);
    reply = `We've swapped the meal in your next box to ${meal}.`;
  }
  if (!r.ok) return escalate(app, tk, { action: `${intent}_failed`, rules: RULE[intent], reason: `the ${intent} was refused by the system (${r.code}) so nothing was changed` });
  await replyAndStatus(app, tk, intent, reply, "solved", ctx);
  const detail = intent === "skip" ? ` for week ${week}` : intent === "pause" ? ` until ${key}` : "";
  return finish(app, tk, `Ticket ${tk.id}: ${intent} done${detail} before the cutoff, customer replied, status solved (${RULE[intent]}).`);
}

export const _dow = dow;
