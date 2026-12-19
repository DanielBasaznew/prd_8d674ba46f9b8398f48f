// Time helpers: virtual_now is the only clock; business dates use the kitchen time zone (DST aware).
const DAY_MS = 86400000;
export const WEEKDAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

export function weekdayOf(text) {
  const m = /\b(sun|mon|tue|wed|thu|fri|sat)[a-z]*/i.exec(String(text ?? ""));
  return m ? WEEKDAYS.indexOf(m[1].toLowerCase()) : null;
}

export function localParts(ms, tz) {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const o = {};
  for (const p of f.formatToParts(new Date(ms))) o[p.type] = Number(p.value);
  return { y: o.year, mo: o.month, d: o.day, h: o.hour, mi: o.minute, s: o.second };
}

function offsetMs(ms, tz) {
  const p = localParts(ms, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}

/** Wall-clock time in tz -> UTC epoch ms. */
export function localToUtc(y, mo, d, h, mi, tz) {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  const t1 = guess - offsetMs(guess, tz);
  return guess - offsetMs(t1, tz);
}

export function addDays({ y, mo, d }, n) {
  const t = new Date(Date.UTC(y, mo - 1, d) + n * DAY_MS);
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

export function dow({ y, mo, d }) {
  return new Date(Date.UTC(y, mo - 1, d)).getUTCDay();
}

export function isoWeek({ y, mo, d }) {
  const date = new Date(Date.UTC(y, mo - 1, d));
  date.setUTCDate(date.getUTCDate() + 4 - (date.getUTCDay() || 7));
  const start = Date.UTC(date.getUTCFullYear(), 0, 1);
  const week = Math.ceil(((date.getTime() - start) / DAY_MS + 1) / 7);
  return `${date.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

/** Date (y,mo,d) of weekday `wd` (0=Sun) inside ISO week "YYYY-Www". */
export function dateInWeek(week, wd) {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) return null;
  const jan4 = new Date(Date.UTC(Number(m[1]), 0, 4));
  const monday = jan4.getTime() - ((jan4.getUTCDay() || 7) - 1) * DAY_MS + (Number(m[2]) - 1) * 7 * DAY_MS;
  const t = new Date(monday + (((wd + 6) % 7)) * DAY_MS);
  return { y: t.getUTCFullYear(), mo: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

export const dateKey = (p) => `${p.y}-${String(p.mo).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
export const cmpDate = (a, b) => Date.UTC(a.y, a.mo - 1, a.d) - Date.UTC(b.y, b.mo - 1, b.d);

/**
 * Cutoff instant (epoch ms) for a delivery date, using cutoffs {tz, byDay}.
 * The cutoff is the latest occurrence of the cutoff weekday on or before the delivery date.
 */
export function cutoffFor(cfg, delivery) {
  const rule = cfg.byDay[dow(delivery)];
  if (!rule) return null;
  let back = rule.day == null ? 1 : (dow(delivery) - rule.day + 7) % 7;
  const base = addDays(delivery, -back);
  return localToUtc(base.y, base.mo, base.d, rule.h, rule.mi, cfg.tz);
}

/** Next delivery date (>= local today) for delivery weekday wd. */
export function nextDelivery(nowMs, tz, wd) {
  const p = localParts(nowMs, tz);
  const today = { y: p.y, mo: p.mo, d: p.d };
  return addDays(today, (wd - dow(today) + 7) % 7);
}
