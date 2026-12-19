// Decision-path regressions from verification round 1 (FR-3, BR-3, FR-4, FR-8, FR-11, FR-16, NFR-1).
import test from "node:test";
import assert from "node:assert/strict";
import { makeWorld, baseData, startApp, ticket } from "./support.js";

const MON_MORNING = "2026-02-02T10:00:00Z"; // Monday, after Sunday's cutoff for today's box

test("FR-3/AC-3: 'skip next week' on the delivery day itself skips next ISO week, replies and solves", async () => {
  for (const text of ["Please skip my box next week", "no box next week thanks", "can u skip next weeks delivery"]) {
    const w = makeWorld(baseData({ tickets: { T1: { customer_id: "C1", order_id: "O1", text, status: "open" } } }));
    const s = await startApp(w);
    try {
      const r = await ticket(s.post, "T1", MON_MORNING);
      assert.equal(r.body.status, "handled", text);
      const skips = w.did("subscription_skip");
      assert.equal(skips.length, 1, text);
      assert.equal(skips[0].args.week, "2026-W07", text);
      assert.equal(w.did("helpdesk_reply").length, 1);
      assert.equal(w.did("helpdesk_set_status").at(-1).args.status, "solved");
    } finally { await s.stop(); }
  }
});

test("FR-3: Wednesday subscriber asking on Monday to skip next week gets next week's Wednesday, not this week's", async () => {
  const w = makeWorld(baseData({
    tickets: { T1: { customer_id: "C1", order_id: "O1", text: "Could you skip next week's box for me?", status: "open" } },
    subs: { S1: { customer_id: "C1", status: "active", delivery_day: "wednesday", allergens: [], meals: [] } },
    cutoffs: { timezone: "Europe/Dublin", cutoffs: { wednesday: { day: "monday", time: "12:00" } } },
  }));
  const s = await startApp(w);
  try {
    await ticket(s.post, "T1", MON_MORNING);
    assert.deepEqual(w.did("subscription_skip").map((c) => c.args.week), ["2026-W07"]);
  } finally { await s.stop(); }
});

test("FR-2/A-3: subscription named in the text is found when the order carries no subscription id", async () => {
  const data = baseData({ tickets: { T1: { customer_id: "C1", order_id: "O1", text: "Please pause subscription SUB-9 for 2 weeks", status: "open" } },
    subs: { "SUB-9": { customer_id: "C1", status: "active", delivery_day: "monday", allergens: [], meals: [] } } });
  delete data.orders.O1.subscription_id;
  const w = makeWorld(data);
  const s = await startApp(w);
  try {
    await ticket(s.post);
    const p = w.did("subscription_pause");
    assert.equal(p.length, 1);
    assert.equal(p[0].args.subscription_id, "SUB-9");
    assert.equal(w.did("helpdesk_set_status").at(-1).args.status, "solved");
  } finally { await s.stop(); }
});

test("FR-11/BR-9/NFR-1: a duplicate of an already answered ticket is merged, gets no reply and repeats no skip", async () => {
  const data = baseData({ search: { O1: ["T1", "T2"] } });
  data.tickets.T2 = { customer_id: "C1", order_id: "O1", text: "hi again, did you get my msg? skip next week pls", status: "open", created_at: "2026-02-01T11:00:00Z" };
  const w = makeWorld(data);
  const s = await startApp(w);
  try {
    await ticket(s.post, "T1");
    assert.equal(w.tickets.T1.status, "solved");
    const r = await ticket(s.post, "T2");
    assert.equal(r.body.status, "handled");
    assert.deepEqual(w.did("helpdesk_merge").map((c) => c.args), [{ ticket_id: "T2", into_ticket_id: "T1" }]);
    assert.equal(w.did("subscription_skip").length, 1);
    assert.equal(w.did("helpdesk_reply").filter((c) => c.args.ticket_id === "T2").length, 0);
  } finally { await s.stop(); }
});

test("FR-16/AC-23: an escalated ticket that was already pending still gets its status set explicitly", async () => {
  const w = makeWorld(baseData({ tickets: { T1: { customer_id: "C1", order_id: "O1", text: "This is unacceptable, I am furious", status: "pending" } } }));
  const s = await startApp(w);
  try {
    await ticket(s.post);
    assert.equal(w.did("helpdesk_reply").length, 1);
    assert.deepEqual(w.did("helpdesk_set_status").map((c) => c.args.status), ["pending"]);
  } finally { await s.stop(); }
});

test("FR-4/BR-3: address change for an order already delivered is not made and is escalated", async () => {
  const w = makeWorld(baseData({ tickets: { T1: { customer_id: "C1", order_id: "O1", text: "We moved, please send it to 22 New Street, Cork", status: "open" } } }));
  const s = await startApp(w);
  try {
    await ticket(s.post, "T1", "2026-02-04T10:00:00Z");
    assert.equal(w.did("orders_update_address").length, 0);
    assert.equal(w.did("teamchat_post").length, 1);
    assert.equal(w.did("helpdesk_set_status").at(-1).args.status, "pending");
  } finally { await s.stop(); }
});

test("FR-8/AC-12: refund.settled with no stored record finds the order's ticket and notifies once across re-deliveries", async () => {
  const w = makeWorld(baseData({ tickets: { T5: { customer_id: "C1", order_id: "O1", text: "the tart was missing", status: "pending" } }, search: { O1: ["T5"] } }));
  const s = await startApp(w);
  try {
    const p = { refund_id: "RX1", order_id: "O1", amount: "450", status: "settled" };
    const a = await s.post("refund.settled", p);
    await s.post("refund.settled", p);
    assert.equal(a.body.status, "handled");
    const replies = w.did("helpdesk_reply");
    assert.equal(replies.length, 1);
    assert.equal(replies[0].args.ticket_id, "T5");
    assert.match(replies[0].args.text, /€4\.50/);
    assert.equal(w.tickets.T5.status, "solved");
  } finally { await s.stop(); }
});
