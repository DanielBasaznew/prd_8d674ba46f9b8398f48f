// Tolerant readers for world answers: flat or wrapped in one key named after the record.
import { weekdayOf } from "./time.js";

const isObj = (v) => v && typeof v === "object" && !Array.isArray(v);
const empty = (v) => v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);
const str = (v) => (v === undefined || v === null ? "" : typeof v === "object" ? str(v.id ?? v.customer_id ?? "") : String(v).trim());

export function unwrap(res, key) {
  if (!isObj(res)) return {};
  const inner = isObj(res[key]) ? res[key] : {};
  const out = { ...inner };
  for (const [k, v] of Object.entries(res)) {
    if (k === key) continue;
    if (empty(out[k]) || (k === "text" && !empty(v))) out[k] = v;
  }
  return out;
}

/** Integer minor units from a number or numeric string; null when not numeric. */
export function minor(v) {
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v) : null;
  if (typeof v === "string" && /^-?\d+(\.\d+)?$/.test(v.trim())) return Math.round(Number(v));
  return null;
}

export function normTicket(res, id) {
  const t = unwrap(res, "ticket");
  const text = [t.text, t.message, t.body, t.description].find((x) => typeof x === "string" && x.trim()) ?? "";
  const merged = t.merged_into ?? t.merged_into_ticket_id ?? t.merged_into_id ?? t.merged_to ?? null;
  return {
    id: str(t.ticket_id ?? t.id) || id,
    customer: str(t.customer_id ?? t.customer),
    order_id: str(t.order_id ?? t.order),
    subscription_id: str(t.subscription_id ?? t.subscription),
    text, status: str(t.status).toLowerCase(),
    merged_into: empty(merged) ? null : str(merged),
    created_at: str(t.created_at ?? t.created ?? t.opened_at),
  };
}

export function normOrder(res, id) {
  const o = unwrap(res, "order");
  return {
    id: str(o.order_id ?? o.id) || id,
    customer: str(o.customer_id ?? o.customer),
    subscription_id: str(o.subscription_id ?? o.subscription),
    delivered_at: str(o.delivered_at ?? o.delivery_at ?? o.delivery_date),
    tz: str(o.tz), address: str(o.address),
    final_sale: o.final_sale === true, gift_card: o.gift_card === true,
    total: minor(o.total),
    items: itemList(o.items ?? o.line_items ?? o.lines),
  };
}

function itemList(v) {
  if (!Array.isArray(v)) return [];
  return v.filter(isObj).map((i) => ({
    name: str(i.name ?? i.title ?? i.item ?? i.product ?? i.meal),
    price: minor(i.price ?? i.unit_price ?? i.amount ?? i.total),
  })).filter((i) => i.name);
}

export function normPayments(res) {
  const p = unwrap(res, "payment");
  const q = isObj(res?.payments) ? res.payments : p;
  const amt = (...keys) => {
    for (const k of keys) {
      let v = q[k];
      if (isObj(v)) v = v.amount ?? v.value ?? v.minor;
      const n = minor(v);
      if (n !== null) return n;
    }
    return null;
  };
  return {
    paid: amt("paid", "paid_amount", "amount_paid", "total_paid", "captured"),
    refunded: amt("refunded", "refunded_amount", "amount_refunded", "total_refunded"),
    credited: amt("credited", "credited_amount", "amount_credited", "total_credited", "credit"),
    remaining: amt("remaining", "remaining_amount", "amount_remaining", "refundable", "refundable_amount"),
  };
}

const list = (v) => (Array.isArray(v) ? v : empty(v) ? [] : String(v).split(/[,;]/));
export function normSub(res, id) {
  const s = unwrap(res, "subscription");
  const known = s.allergens !== undefined && s.allergens !== null;
  const allergens = list(s.allergens).map((a) => str(a).toLowerCase()).filter((a) => a && !/^(none|no|n\/a|nil)$/.test(a));
  const meals = list(s.meals).map((m) => (isObj(m)
    ? { name: str(m.name ?? m.meal ?? m.id), allergens: Array.isArray(m.allergens) ? m.allergens.map((a) => str(a).toLowerCase()) : null }
    : { name: str(m), allergens: null }));
  return { id: str(s.subscription_id ?? s.id) || id, customer: str(s.customer_id ?? s.customer), status: str(s.status).toLowerCase(),
    delivery_day: weekdayOf(s.delivery_day ?? s.day), allergens_known: known, allergens, meals };
}

function timeOf(s) {
  const m = /(\d{1,2}):(\d{2})/.exec(s);
  return m ? { h: Number(m[1]), mi: Number(m[2]) } : null;
}
function ruleFrom(v, fallbackDay, keyed = false) {
  if (typeof v === "string") {
    const t = timeOf(v);
    const iso = /(\d{4})-(\d{2})-(\d{2})/.exec(v);
    const day = iso ? new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3])).getUTCDay() : weekdayOf(v);
    return t ? { day: day ?? fallbackDay ?? null, ...t } : null;
  }
  if (!isObj(v)) return null;
  const cd = v.cutoff_day ?? v.cutoffDay ?? v.cutoff_weekday ?? (v.delivery_day !== undefined || keyed ? v.day : undefined);
  const ct = v.cutoff_time ?? v.cutoffTime ?? v.time ?? v.local_time ?? v.at;
  if (typeof ct === "string" && timeOf(ct)) return { day: weekdayOf(cd) ?? fallbackDay ?? null, ...timeOf(ct) };
  const inner = v.cutoff ?? v.cutoff_at ?? v.deadline;
  if (inner !== undefined) { const r = ruleFrom(inner, weekdayOf(cd) ?? fallbackDay); if (r) return r; }
  return null;
}

/** -> {tz, byDay: {0..6: {day,h,mi}}} */
export function normCutoffs(res) {
  const r = Array.isArray(res) ? { cutoffs: res } : unwrap(res, "cutoffs");
  const tz = str(r.tz ?? r.timezone ?? r.time_zone ?? r.kitchen_tz ?? r.kitchen_time_zone);
  const src = r.cutoffs ?? r.days ?? r.delivery_days ?? r.by_day ?? r;
  const byDay = {};
  const put = (dd, v, keyed) => {
    const d = weekdayOf(dd); const rule = ruleFrom(v, undefined, keyed);
    if (d !== null && rule) byDay[d] = rule;
  };
  if (Array.isArray(src)) {
    for (const e of src) if (isObj(e)) put(e.delivery_day ?? e.deliveryDay ?? e.delivery ?? e.for ?? e.day ?? e.name, e);
  } else if (isObj(src)) {
    for (const [k, v] of Object.entries(src)) if (weekdayOf(k) !== null && /^[a-z]+$/i.test(k)) put(k, v, true);
  }
  return { tz, byDay };
}

export function idList(res, key = "tickets") {
  const arr = Array.isArray(res) ? res : Array.isArray(res?.[key]) ? res[key] : Array.isArray(res?.ids) ? res.ids
    : Array.isArray(res?.results) ? res.results : [];
  const pick = (x) => (key === "orders" ? (x.order_id ?? x.id) : (x.ticket_id ?? x.id));
  return arr.map((x) => str(isObj(x) ? pick(x) : x)).filter(Boolean);
}
