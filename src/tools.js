// World client wrapper: short retries with the same facts, ledger-backed idempotency, outage signalling.
export class Outage extends Error {
  constructor(message) { super(message); this.outage = true; }
}

const TRANSIENT = /internal|timeout|timed_out|unavailable|gateway|outcome_unknown|unknown_outcome|rate_limit|busy|transient|server|network|upstream|unreachable|econn|fetch|too_many/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function scrub(text, secrets = [process.env.WORLD_GATEWAY_TOKEN]) {
  let s = String(text ?? "");
  for (const x of secrets) if (x && x.length >= 4) s = s.split(x).join("[redacted]");
  return s.replace(/Bearer\s+[A-Za-z0-9._~+/=-]{8,}/g, "Bearer [redacted]");
}

export function createTools({ world, db, attempts = 3, delayMs = 150 }) {
  async function call(tool, args, facts) {
    let last = "no attempt";
    for (let i = 0; i < attempts; i++) {
      try {
        const result = await world.callTool(tool, args, facts);
        return { ok: true, result };
      } catch (e) {
        const code = String(e?.code ?? "");
        const transient = !(e && "code" in e && code && !TRANSIENT.test(code)) || e?.name === "TypeError";
        if (!transient) return { ok: false, code, message: scrub(e.message) };
        last = scrub(`${tool}: ${code || e?.message || "error"}`);
        if (i < attempts - 1) await sleep(delayMs * (i + 1));
      }
    }
    throw new Outage(last);
  }

  return {
    /** Read-only call. Returns the result, or null when the world answers with a business error (e.g. not found). */
    async read(tool, args) {
      const r = await call(tool, args);
      return r.ok ? (r.result ?? {}) : null;
    },
    /**
     * State-changing call, once per business key. facts identify the action; key = facts joined.
     * Returns {ok:true,result,replayed} or {ok:false,code,message}. Throws Outage when unconfirmed.
     */
    async act(tool, args, facts, ctx = {}) {
      const key = facts.join(":");
      const done = db.getAction(key);
      if (done !== undefined) return { ok: true, result: done, replayed: true };
      const r = await call(tool, args, facts);
      if (r.ok) {
        db.putAction(key, r.result ?? {});
        db.audit(ctx.at, ctx.ref, ctx.rule, tool, key, ctx.note ?? "ok");
      } else {
        db.audit(ctx.at, ctx.ref, ctx.rule, tool, key, `refused ${r.code}`);
      }
      return r;
    },
  };
}
