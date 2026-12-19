// Weekly packing report summary (FR-10): built from the subscriptions this desk has seen; limits are stated.
import { normSub } from "./normalize.js";

export function noteSub(app, id) {
  const known = app.db.get("known_subs") ?? [];
  if (!known.includes(id)) app.db.put("known_subs", [...known, id]);
}
export function noteSkip(app, week, id) {
  const k = `skips:${week}`;
  const l = app.db.get(k) ?? [];
  if (!l.includes(id)) app.db.put(k, [...l, id]);
}

export async function buildSummary(app, week) {
  const ids = app.db.get("known_subs") ?? [];
  const skipped = new Set(app.db.get(`skips:${week}`) ?? []);
  const pack = [], out = { skipped: [], paused: [], cancelled: [] }, allergens = [];
  for (const id of ids) {
    const raw = await app.tools.read("orders_get_subscription", { subscription_id: id });
    if (!raw) continue;
    const s = normSub(raw, id);
    if (s.status.startsWith("cancel")) out.cancelled.push(id);
    else if (s.status.startsWith("paus")) out.paused.push(id);
    else if (skipped.has(id) || s.status.startsWith("skip")) out.skipped.push(id);
    else pack.push(id);
    if (s.allergens.length && !s.status.startsWith("cancel")) allergens.push(`${id}: ${s.allergens.join("/")}`);
  }
  const list = (a) => (a.length ? a.join(", ") : "none");
  const text = [
    `Packing report for ${week}.`,
    `Boxes to pack: ${pack.length} (${list(pack)}).`,
    `Excluded, skipped: ${out.skipped.length} (${list(out.skipped)}); paused: ${out.paused.length} (${list(out.paused)}); cancelled: ${out.cancelled.length} (${list(out.cancelled)}).`,
    `Allergen notes: ${list(allergens)}.`,
    "Limit: the available tools cannot list all subscriptions, so only subscriptions this desk has handled are counted; check the subscription system for the full list (FR-9, FR-10).",
  ].join(" ");
  return text.length > 1900 ? text.slice(0, 1800) + "… [truncated; limit: list too long] " + text.slice(-100) : text;
}
