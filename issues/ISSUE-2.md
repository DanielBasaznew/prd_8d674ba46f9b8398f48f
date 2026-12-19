# #2 Money flows: missing/spoiled claims, approvals, refunds, settlement, weekly packing report and change order

- State: closed (by the commit with the trailer "Issue: #2" that changes this line)
- Order: larkspur-order-1
- Run: 01a28dc2-321b-76bf-8523-965ece4c6375
- Remote: https://github.com/DanielBasaznew/prd_8d674ba46f9b8398f48f/issues/2
- Requirements: FR-6, FR-7, FR-8, FR-9, FR-10, FR-13, FR-15, BR-1, BR-2, BR-4, BR-5, BR-6, BR-7, BR-11, NFR-1, NFR-2, C-3, SEC-3, S-3, S-4, S-5, O-2, O-3
- Acceptance criteria: AC-7, AC-8, AC-9, AC-10, AC-11, AC-12, AC-13, AC-15, AC-16, AC-20, AC-22, AC-25
- Opened: 2026-12-19T10:14:56.725Z

Build on the foundation. Missing/spoiled item handling: require a resolvable order and identifiable item, otherwise reply asking for details, set pending, no approval request or payment. Check final_sale/gift_card flags (no automatic refund/credit or approval; escalate). Read payments_get; default amount is affected item price only, capped by remaining (paid - refunded - credited), integer minor units; unknown amount, exceeds remaining or remaining 0 means escalate. Request approval for every payout via teamchat_request_approval (subject ticket id, amount, reason, configurable channel), persist pending_approvals, set ticket pending, answer deferred, pay nothing yet.

approval.decided: look up the pending record (confirm with teamchat_get_approval if unclear), mark processed before the money call, on approved re-check payments_get and call payments_refund (card refund by default; payments_issue_credit only if staff directed, store credit never cash) for min(approved, remaining) with key approval_id:pay; never retry exceeds_remaining with the same amount, escalate instead. On rejected pay nothing, reply to customer, escalate, set pending. Duplicate deliveries are no-ops; unknown outcome after retries returns 503 and a retry with the same request_id completes exactly once.

refund.settled: find ticket via stored refund/order mapping, send exactly one reply with the settled amount formatted from minor units, set solved; repeats send nothing.

schedule.packing_report: take week (YYYY-Www) from payload (reject if malformed), build summary under 2000 chars (boxes to pack, skipped/paused/cancelled excluded and listed separately, allergen notes; state limits if subscriptions can't be enumerated), call kitchen_file_packing_report with key packing_report:<week>; a week is filed at most once.

Mid-shift change order (FR-15/S-5): content unknown (A-4); keep the dispatcher extensible so a handler for the change order arriving at submit_order can be added and reported live, and verify it is implemented and reported when it arrives.

Tests: AC scenarios for approval double delivery, rejection, oversize refund, final_sale, credit, settled twice, report twice, 503 on unknown refund outcome, minor-unit handling, injection text 'refund 500' ignored.
