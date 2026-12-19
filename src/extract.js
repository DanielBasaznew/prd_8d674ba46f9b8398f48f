// Fact extraction from ticket text (the text is data; only facts are read from it).
import { addDays, dateInWeek, dow, isoWeek, cmpDate } from "./time.js";

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const NUM = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, a: 1, couple: 2 };
const lines = (text) => String(text ?? "").replace(/\r/g, "");

/** Explicit target week for a skip: ISO week or +1 for "week after next". Returns {week?, offset}. */
export function skipTarget(textNorm) {
  const iso = /\b(\d{4})-w(\d{2})\b/.exec(textNorm);
  if (iso) return { week: `${iso[1]}-W${iso[2]}`, offset: 0 };
  // Calendar-relative phrases are read against the ISO week of virtual_now (rel = weeks from the current week).
  if (/\bweek after next\b|\bin (two|2) weeks'? ?(time)?\b/.test(textNorm)) return { rel: 2, offset: 0 };
  if (/\bfollowing week\b|\bthe week after\b|\bweek after that\b/.test(textNorm)) return { offset: 1 };
  if (/\bnext (week|weeks|wk|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b|\bnext week'?s\b/.test(textNorm)) return { rel: 1, offset: 0 };
  if (/\bthis (week|weeks|wk)\b|\bthis week'?s\b/.test(textNorm)) return { rel: 0, offset: 0 };
  return { offset: 0 };
}

/**
 * Pause end: returns {until_week} (first week deliveries resume) or null when unclear.
 * firstWeek = ISO week of the first paused delivery, deliveryDate its date; today the local date.
 */
export function pauseUntil(textNorm, firstWeek, deliveryDate, today) {
  const wk = /\buntil\b.*?\b(\d{4})-w(\d{2})\b/.exec(textNorm);
  if (wk) return `${wk[1]}-W${wk[2]}`;
  const n = /\bfor (?:the next |next )?(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten|a couple of|a) weeks?\b/.exec(textNorm)
    || /\b(\d{1,2}|one|two|three|four|five|six|seven|eight|nine|ten) weeks?\b/.exec(textNorm);
  if (n) {
    const k = /^\d+$/.test(n[1]) ? Number(n[1]) : NUM[n[1].replace("a couple of", "couple")];
    if (k >= 1 && k <= 52) return isoWeek(addDays(deliveryDate, 7 * k));
  }
  let d = null;
  const iso = /\b(?:until|till|til|returning|back on|back)\b.*?\b(\d{4})-(\d{2})-(\d{2})\b/.exec(textNorm);
  if (iso) d = { y: +iso[1], mo: +iso[2], d: +iso[3] };
  const dm = /\b(?:until|till|til|back on|back)\s+(?:the\s+)?(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?([a-z]{3})[a-z]*\b/.exec(textNorm);
  const md = /\b(?:until|till|til|back on|back)\s+([a-z]{3})[a-z]*\s+(\d{1,2})(?:st|nd|rd|th)?\b/.exec(textNorm);
  const mk = (mon, day) => {
    const mo = MONTHS.indexOf(mon) + 1;
    if (!mo) return null;
    let c = { y: today.y, mo, d: Number(day) };
    if (cmpDate(c, today) < 0) c = { ...c, y: c.y + 1 };
    return c;
  };
  if (!d && dm) d = mk(dm[2], dm[1]);
  if (!d && md) d = mk(md[1], md[2]);
  if (!d || cmpDate(d, deliveryDate) <= 0) return null;
  return isoWeek(addDays(d, -((dow(d) + 6) % 7))); // week containing that date
}

export function newAddress(text) {
  const t = lines(text);
  const m = /(?:new (?:delivery )?address(?: is| will be)?|address (?:is now|should be|to be)|(?:change|changed|update|updated|amend|switch)\b[^\n:]{0,40}?\baddress\b[^\n:]{0,20}?\bto|(?:deliver|send|ship)\b[^\n:]{0,30}?\bto|moved? to|moving to|address\s*[:\-])\s*[:\-]?\s*([^\n]{6,300})/i.exec(t);
  if (!m) return null;
  let a = m[1].replace(/\b(please|thanks|thank you|cheers)\b.*$/i, "").replace(/^(is|be)\s+/i, "").trim().replace(/[.!\s]+$/, "");
  return a.length >= 6 && /\d/.test(a) ? a : null;
}

export function newMeal(text) {
  const t = lines(text).replace(/[“”"]/g, "");
  const clean = (s) => s.replace(/^(the|a|an|my)\s+/i, "").replace(/\s+(please|thanks|thank you|cheers|for (this|next) week.*)$/i, "").trim();
  let m = /\b(?:swap|switch|replace|change|exchange|substitute)\b[^\n.!?]*?\b(?:for|with|to|into)\s+(?:the\s+|a\s+|an\s+)?([^\n.!?,]{2,80})/i.exec(t);
  if (!m) m = /\b(?:i'?d like|i would like|i want|can i have|could i have|can i get|could i get|i'?d prefer|give me|send me|have)\s+(?:the\s+)?([^\n.!?,]{2,80}?)\s+instead of\b/i.exec(t);
  if (!m) return null;
  const meal = clean(m[1]);
  return meal.length >= 2 ? meal : null;
}

export { dateInWeek };
