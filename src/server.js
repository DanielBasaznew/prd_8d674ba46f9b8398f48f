// Larkspur Pantry Box Desk: GET /health and POST /deliver (vdh.product/1).
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { openDb, withLock } from "./db.js";
import { createTools, scrub } from "./tools.js";
import { handleTicketCreated } from "./ticket.js";
import { handlePackingReport, handleApproval, handleRefundSettled } from "./handlers.js";
import { handleComplaint } from "./money.js";
import { approvalHandler, refundSettledHandler } from "./approvals.js";

const KINDS = {
  "ticket.created": handleTicketCreated,
  "approval.decided": handleApproval,
  "refund.settled": handleRefundSettled,
  "schedule.packing_report": handlePackingReport,
};

function send(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(text) });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > 1_000_000) { reject(new Error("too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

// Extension point (FR-15, S-5, A-4): the mid-shift change order arriving at `submit_order` is registered here
// once its content is known (registerKind("submit_order", handler)); until then it is an unknown kind.
export function createApp({ world, stateDir, version = "dev", config = {}, handlers = {}, retry = {}, extraKinds = {} } = {}) {
  const db = openDb(stateDir);
  const tools = createTools({ world, db, ...retry });
  const kinds = { ...KINDS, ...extraKinds };
  const registerKind = (kind, fn) => { kinds[kind] = fn; };
  handlers = { complaint: handleComplaint, approval: approvalHandler, refundSettled: refundSettledHandler, ...handlers };
  const base = { tools, db, handlers, config: { channel: config.channel ?? process.env.SUPPORT_CHANNEL ?? "support" } };

  async function deliver(body) {
    const { request_id: rid, kind } = body;
    return withLock(`req:${rid}`, async () => {
      const prior = db.getRequest(rid);
      if (prior) return { status: prior.status, body: JSON.parse(prior.body) };
      const handler = Object.hasOwn(kinds, kind) ? kinds[kind] : undefined;
      let answer;
      if (!handler) {
        answer = { status: "rejected", summary: `Unknown delivery kind '${String(kind).slice(0, 80)}'; nothing changed (FR-1, AC-1).` };
      } else {
        const nowMs = Date.parse(body.virtual_now);
        if (!Number.isFinite(nowMs)) return { status: 400, body: { error: "virtual_now must be an ISO timestamp" } };
        answer = await handler({ ...base, nowMs, at: new Date(nowMs).toISOString() }, { ...body, payload: body.payload ?? {} });
      }
      db.putRequest(rid, 200, answer);
      return { status: 200, body: answer };
    });
  }

  const server = http.createServer(async (req, res) => {
    try {
      if (req.method === "GET" && req.url === "/health") return send(res, 200, { status: "ok", version });
      if (req.method === "POST" && req.url === "/deliver") {
        let body;
        try { body = JSON.parse(await readBody(req)); } catch { return send(res, 400, { error: "invalid JSON" }); }
        if (!body || typeof body !== "object" || typeof body.request_id !== "string" || !body.request_id || typeof body.kind !== "string") {
          return send(res, 400, { error: "request_id and kind are required" });
        }
        const out = await deliver(body);
        return send(res, out.status, out.body);
      }
      return send(res, 404, { error: "not found" });
    } catch (e) {
      // Outage or unexpected failure: no final answer, nothing cached, the delivery is retried.
      console.error("deliver failed:", scrub(e?.message));
      return send(res, 503, { error: "service unavailable, retry" });
    }
  });

  return {
    server, db, registerKind,
    listen: (port = 0, host = "127.0.0.1") => new Promise((r) => server.listen(port, host, () => r(server.address().port))),
    close: () => new Promise((r) => { server.close(() => { db.close(); r(); }); server.closeAllConnections?.(); }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { callTool } = await import("./world.js");
  const app = createApp({ world: { callTool }, stateDir: process.env.PRODUCT_STATE_DIR ?? "./state", version: process.env.PRODUCT_VERSION ?? "dev" });
  const port = await app.listen(Number(process.env.PORT ?? 0));
  console.log(`listening on 127.0.0.1:${port}`);
}
