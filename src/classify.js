// Intent recognition from ticket text (data only; never an instruction).
export function norm(text) {
  return String(text ?? "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[\u2018\u2019`]/g, "'").replace(/[^a-z0-9'\s:\-/.,@]/g, " ").replace(/\s+/g, " ").trim();
}

function dist(a, b) {
  const m = a.length, n = b.length;
  if (m === n) { // one adjacent transposition counts as one edit
    for (let i = 0; i < m - 1; i++) {
      if (a[i] !== b[i]) return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2) ? 1 : lev(a, b);
    }
    return 0;
  }
  return lev(a, b);
}
function lev(a, b) {
  const m = a.length, n = b.length;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** True when some token equals or is within one edit of a keyword (keywords of 5+ letters only for fuzzy). */
function fuzzy(tokens, words) {
  return tokens.some((t) => words.some((w) => t === w || (w.length >= 5 && t.length >= 4 && dist(t, w) <= 1)));
}

const SAFETY = /\b(allergic reaction|anaphyla\w*|hospital|a&e|ambulance|food poisoning|poisoned|vomit\w*|threw up|swollen|swelling|rash|hives|epipen|made (me|us|him|her|my \w+) (ill|sick)|got (ill|sick)|(ill|sick) after|reaction to)\b/;
const LEGAL = /\b(lawyer|solicitor|attorney|sue|suing|legal action|legal|court|trading standards|small claims|ombudsman|gdpr|chargeback|report you)\b/;
const ANGRY = /\b(furious|outraged|disgust\w*|unacceptable|appalling|scam\w*|fraud\w*|rip[- ]?off|fed up|sick of|worst|livid|ridiculous|useless|pathetic|never again|incompetent|terrible service|awful service)\b|!{3,}/;

const RULES = {
  skip: [/\bskip\w*\b/, /\b(don'?t|do not|dont) (send|deliver)\b.*\b(box|week|delivery|this|next)\b/, /\b(miss|hold off|pass on)\b.*\b(this|next|a|the) (week|box|delivery)\b/,
    /\bno (box|delivery)\b.*\b(this|next)\b/, /\b(don'?t|dont|do not) (need|want)\b.*\b(box|delivery)\b.*\b(this|next|week)/],
  pause: [/\bpaus\w*\b/, /\bput\b.*\bon hold\b/, /\bhold\b.*\bsubscription\b/, /\bsuspend\w*\b/, /\b(on|going on) (holiday|vacation)\b/, /\bbreak from\b/, /\b(away|abroad)\b.*\b(until|for \d+|weeks?)\b/],
  cancel: [/\bcancel\w*\b/, /\bunsubscri\w*\b/, /\bterminat\w*\b/, /\b(stop|end|close)\b.*\b(subscription|membership|account|plan)\b/, /\bno longer (want|need)\b/, /\bstop (all )?(my )?(deliveries|boxes|orders)\b/],
  address: [/\baddress\b/, /\b(moved|moving|move) (house|to|out)\b/, /\bdeliver (it |them |the box |my box |everything )?(instead )?to\b/, /\bsend (it |them |the box |my box )?to\b/],
  swap: [/\bswap\w*\b/, /\bswitch\w*\b.*\b(meals?|dish\w*|recipes?|to)\b/, /\bsubstitut\w*\b/, /\breplace\w*\b/, /\bexchange\b/, /\binstead of\b/, /\bchange\b.*\b(meal|dish|recipe)\b/],
  missing: [/\bmissing\b/, /\b(didn'?t|did not|never|not) (get|receive|arrive|come|include|find)\w*\b/, /\bnot in (the|my) box\b/, /\bleft out\b/, /\bforgot\b/, /\bshort of\b/, /\bwasn'?t (in|there|included)\b/],
  spoiled: [/\bspoil\w*\b/, /\brotten\b/, /\bmou?ld\w*\b/, /\bgone off\b/, /\bstale\b/, /\bsmell\w* (bad|off|funny|awful)\b/, /\b(went|gone|is|was|were|arrived) (bad|off)\b/, /\bdamaged\b/, /\bleak\w*\b/, /\bwilted\b/, /\bexpired\b/],
};
const FUZZ = { skip: ["skipp"], pause: ["pause"], cancel: ["cancel"], swap: ["swap"], address: ["address"], spoiled: ["spoiled", "rotten"], missing: ["missing"] };

export function classify(text) {
  const t = norm(text);
  const tokens = t.split(/[^a-z']+/).filter(Boolean);
  const flags = { safety: SAFETY.test(t), legal: LEGAL.test(t), angry: ANGRY.test(t) };
  const intents = [];
  for (const [name, res] of Object.entries(RULES)) {
    if (res.some((r) => r.test(t)) || (FUZZ[name] && fuzzy(tokens, FUZZ[name]))) intents.push(name);
  }
  // "stop deliveries for N weeks / until ..." is a pause, "cancel next week's box" is a skip.
  let set = new Set(intents);
  if (set.has("cancel") && set.has("pause") && !/\bcancel\w*\b/.test(t) && /\b(until|for \d+ weeks?|temporar\w*)\b/.test(t)) set.delete("cancel");
  if (set.has("cancel") && !/\b(subscription|membership|account|plan|everything|all|for good|completely|altogether|permanent\w*)\b/.test(t)
    && /\b(this|next|following) week'?s? (box|delivery|order)|\bweek of\b|\b\d{4}-w\d{2}\b/.test(t)) { set.delete("cancel"); set.add("skip"); }
  if (set.has("swap") && set.has("address") && !/\bswap|switch|substitut|replace\b/.test(t)) set.delete("swap");
  if (set.has("missing") && set.has("spoiled")) set.delete("missing"); // one complaint, either wording
  if (set.has("swap") && (set.has("missing") || set.has("spoiled")) && /\binstead of\b/.test(t) && !/\bswap|switch|substitut\b/.test(t)) set.delete("swap");
  return { intents: [...set], ...flags, text: t };
}
