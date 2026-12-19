// Policy pages are reference only (FR-14): staff/cutoff data prevails; differences are flagged to staff once.
import { unwrap } from "./normalize.js";
import { weekdayOf, WEEKDAYS } from "./time.js";
import { chan } from "./flow.js";

const PAIR = /\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b[^\n\d]{0,20}?(\d{1,2}):(\d{2})/gi;

export async function checkPolicies(app, cfg) {
  try {
    const list = await app.tools.read("policy_list", {});
    const pages = (Array.isArray(list) ? list : list?.pages ?? list?.policies ?? []).map((p) => ({
      id: String(p.id ?? p.page_id ?? ""), updated: String(p.updated ?? p.updated_at ?? p.last_updated ?? ""),
    })).filter((p) => p.id);
    const known = Object.values(cfg.byDay).map((r) => `${r.day}:${r.h}:${r.mi}`);
    for (const p of pages) {
      const flagKey = ["policy", "flag", p.id, p.updated];
      if (app.db.getAction(flagKey.join(":")) !== undefined) continue;
      const raw = await app.tools.read("policy_read", { page_id: p.id });
      if (!raw) continue;
      const page = unwrap(raw, "page");
      const text = String(page.text ?? page.content ?? page.body ?? "");
      const diffs = [...text.matchAll(PAIR)].map((m) => ({ day: weekdayOf(m[1]), h: +m[2], mi: +m[3] }))
        .filter((x) => !known.includes(`${x.day}:${x.h}:${x.mi}`));
      if (!diffs.length) continue;
      const d = diffs[0];
      const msg = `Policy page ${p.id} mentions ${WEEKDAYS[d.day]} ${String(d.h).padStart(2, "0")}:${String(d.mi).padStart(2, "0")}, which differs from the kitchen cutoffs. The kitchen cutoffs were applied; the page may be out of date (FR-14).`;
      await app.tools.act("teamchat_post", { channel: chan(app), text: msg }, flagKey, { at: app.at, ref: p.id, rule: "FR-14" });
    }
  } catch (e) {
    if (!e?.outage) throw e; // policy is reference only: an outage there must not block the ticket
  }
}
