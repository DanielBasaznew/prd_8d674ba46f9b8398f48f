// Non-ticket kinds. Money flows (approval/refund) are driven by stored pending records; unknown ones are no-ops.
import { withLock } from "./db.js";
import { buildSummary } from "./report.js";

const WEEK = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/;

export async function handlePackingReport(app, d) {
  const week = String(d.payload?.week ?? "").trim();
  if (!WEEK.test(week)) return { status: "rejected", summary: "schedule.packing_report needs payload.week as YYYY-Www; nothing filed (FR-9)." };
  return withLock(`report:${week}`, async () => {
    if (app.db.getAction(`packing_report:${week}`) !== undefined) return { status: "handled", summary: `Packing report for ${week} was already filed; nothing repeated (FR-9, NFR-1).` };
    const summary = (await buildSummary(app, week)).slice(0, 2000);
    const r = await app.tools.act("kitchen_file_packing_report", { week, summary }, ["packing_report", week], { at: app.at, ref: week, rule: "FR-9" });
    if (!r.ok) return { status: "handled", summary: `Packing report for ${week} was refused (${r.code}); not filed (FR-9).` };
    return { status: "handled", summary: `Packing report for ${week} filed once (FR-9, NFR-1).` };
  });
}

export async function handleApproval(app, d) {
  const id = String(d.payload?.approval_id ?? "").trim();
  if (!id) return { status: "rejected", summary: "approval.decided needs payload.approval_id; nothing changed." };
  if (app.handlers?.approval) return app.handlers.approval(app, d);
  return withLock(`approval:${id}`, async () => ({ status: "handled", summary: `Approval ${id} has no pending record here; nothing paid (FR-7).` }));
}

export async function handleRefundSettled(app, d) {
  const id = String(d.payload?.refund_id ?? "").trim();
  if (!id) return { status: "rejected", summary: "refund.settled needs payload.refund_id; nothing changed." };
  if (app.handlers?.refundSettled) return app.handlers.refundSettled(app, d);
  return withLock(`refund:${id}`, async () => ({ status: "handled", summary: `Refund ${id} has no known ticket; recorded, nothing sent (FR-8).` }));
}
