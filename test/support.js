// Test support: a fake world client and an isolated app + HTTP helper.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createApp } from "../src/server.js";
import { WorldError } from "../src/world.js";

const MUTATING = new Set(["helpdesk_merge", "helpdesk_reply", "helpdesk_set_status", "kitchen_file_packing_report", "orders_update_address",
  "payments_issue_credit", "payments_refund", "subscription_cancel", "subscription_pause", "subscription_skip", "subscription_swap",
  "teamchat_post", "teamchat_request_approval"]);

export const CUTOFFS = { timezone: "Europe/Dublin", cutoffs: { monday: { day: "sunday", time: "18:00" } } };

export function makeWorld(data = {}) {
  const w = {
    calls: [], effects: [], fail: {}, seen: new Map(),
    tickets: data.tickets ?? {}, orders: data.orders ?? {}, subs: data.subs ?? {},
    cutoffs: data.cutoffs ?? CUTOFFS, search: data.search ?? {}, policies: data.policies ?? { list: [], pages: {} },
    wrapped: data.wrapped ?? false,
    async callTool(tool, args = {}, facts) {
      w.calls.push({ tool, args, facts });
      const f = w.fail[tool];
      if (f && f.times > 0) { f.times--; throw new WorldError(f.code ?? "internal", "temporarily failing"); }
      if (MUTATING.has(tool)) {
        if (!facts) throw new WorldError("bad_request", "facts required");
        const key = tool + "|" + facts.join(":");
        if (w.seen.has(key)) return w.seen.get(key);
        const res = w.mutate(tool, args);
        w.seen.set(key, res);
        w.effects.push({ tool, args, facts });
        return res;
      }
      return w.read(tool, args);
    },
    mutate(tool, args) {
      if (tool === "helpdesk_reply" && w.tickets[args.ticket_id]?.merged_into) throw new WorldError("ticket_merged", "merged");
      if (tool === "helpdesk_set_status" && w.tickets[args.ticket_id]) w.tickets[args.ticket_id].status = args.status;
      if (tool === "helpdesk_merge") w.tickets[args.ticket_id].merged_into = args.into_ticket_id;
      if (tool === "orders_update_address") w.orders[args.order_id].address = args.address;
      if (tool === "teamchat_request_approval") return { approval_id: `AP${w.effects.length + 1}` };
      if (tool === "payments_refund") {
        const p = w.payments?.[args.order_id];
        if (p && args.amount > p.remaining) throw new WorldError("exceeds_remaining", "above remaining");
        return { refund_id: `RF${w.effects.length + 1}` };
      }
      return { done: true };
    },
    read(tool, a) {
      const wrap = (k, v) => (w.wrapped ? { [k]: v } : v);
      const nf = () => { throw new WorldError("not_found", "not found"); };
      switch (tool) {
        case "helpdesk_get_ticket": return w.tickets[a.ticket_id] ? wrap("ticket", { ticket_id: a.ticket_id, ...w.tickets[a.ticket_id] }) : nf();
        case "helpdesk_search": return { tickets: w.search[a.query] ?? [] };
        case "orders_get": return w.orders[a.order_id] ? wrap("order", { order_id: a.order_id, ...w.orders[a.order_id] }) : nf();
        case "orders_get_subscription": return w.subs[a.subscription_id] ? wrap("subscription", { subscription_id: a.subscription_id, ...w.subs[a.subscription_id] }) : nf();
        case "payments_get": return w.payments?.[a.order_id] ?? { paid: "2500", refunded: 0, credited: 0, remaining: 2500 };
        case "teamchat_get_approval": return { approval: { status: w.approvalStatus ?? "pending" } };
        case "kitchen_get_cutoffs": return w.cutoffs;
        case "policy_list": return { pages: w.policies.list };
        case "policy_read": return { page: { text: w.policies.pages[a.page_id] ?? "" } };
        default: return nf();
      }
    },
    count: (tool) => w.calls.filter((c) => c.tool === tool).length,
    did: (tool) => w.effects.filter((c) => c.tool === tool),
  };
  return w;
}

export const baseData = (over = {}) => ({
  tickets: { T1: { customer_id: "C1", order_id: "O1", text: "Please skip my box next week", status: "open", created_at: "2026-02-01T10:00:00Z" } },
  orders: { O1: { customer_id: "C1", total: 2500, address: "1 Old Road, Dublin", delivered_at: "2026-02-02 09:00", tz: "Europe/Dublin", subscription_id: "S1" } },
  subs: { S1: { customer_id: "C1", status: "active", delivery_day: "monday", allergens: [], meals: ["Chicken curry"] } },
  ...over,
});

export async function startApp(world, opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "larkspur-"));
  const app = createApp({ world, stateDir: dir, version: "t1", retry: { attempts: 3, delayMs: 1 }, ...opts });
  const port = await app.listen(0);
  let n = 0;
  const post = async (kind, payload, virtual_now = "2026-02-01T17:00:00Z", request_id = `r${++n}`) => {
    const r = await fetch(`http://127.0.0.1:${port}/deliver`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ request_id, kind, virtual_now, payload, attempt: 1 }) });
    return { http: r.status, body: await r.json(), request_id };
  };
  const stop = async () => { await app.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { app, port, post, stop, dir };
}

export const ticket = (post, id = "T1", now, rid) => post("ticket.created", { ticket_id: id, order_id: "O1" }, now, rid);
