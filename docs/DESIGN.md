# Design (mold revision 1)

Written by the harness's analyse stage from the mold. The mold (mold/mold.json) is the source of truth.

Larkspur Pantry Box Desk is a stateless-per-request backend service behind POST /deliver (vdh.product/1). It handles ticket.created by reading the ticket, order, payments and subscription through the client's tools. It classifies the request as skip, pause, cancel, address change, swap, missing item, spoiled item, or other/unclear. Rules for cutoffs, ownership, allergens, amounts and approvals are computed in code. Every state-changing call uses a deterministic idempotency key. Money actions always go through teamchat approval first, and are executed on approval.decided. refund.settled notifies the customer once. schedule.packing_report files the weekly report once per week. Unknown kinds are rejected. Outages return HTTP 503 with no final answer. Customer text is treated as data only. Unanswered policy parameters use the conservative defaults recorded in the mold and are flagged as open questions.

## Delivery kinds
- `ticket.created`: New customer ticket. Read ticket, order, payments and subscription. Merge duplicates, classify, then act, ask the customer, or escalate. Reply and set status. A re-delivery under a new request_id repeats no action. (FR-1, FR-2, FR-3, FR-4, FR-5, FR-6, FR-11, FR-12, FR-13, FR-16, WF-1, WF-2, WF-3, S-1, S-2)
- `approval.decided`: Decision on an approval the product requested. Approved: pay the pending refund or credit once with the approved amount. Rejected: no payment, tell the customer, escalate. Duplicates are no-ops. (FR-7, BR-1, BR-2, BR-5, BR-6, NFR-1, S-3)
- `refund.settled`: A refund has settled. Tell the customer once on the relevant ticket and set it solved. A repeat sends nothing. (FR-8, S-3)
- `schedule.packing_report`: File the weekly packing report for the payload week once, with a week-derived idempotency key. (FR-9, FR-10, WF-4, S-4)
- `schedule.<other job>`: Any other schedule.<job> kind is not named by the mold, so it is answered rejected with no change (unknown kind). This includes schedule.weekly_report and schedule.daily_summary, which the mold does not define. (FR-1)
- `submit_order (mid-shift change order)`: The change order arrives mid-shift. Its content is unknown (A-4), so the handler is added when it arrives and reported live. Until then it is an unknown kind and is rejected. (FR-15, S-5, A-4)

## Tools used
- `helpdesk_get_ticket`
- `helpdesk_search`
- `helpdesk_merge`
- `helpdesk_reply`
- `helpdesk_set_status`
- `orders_get`
- `orders_get_subscription`
- `orders_search`
- `orders_update_address`
- `payments_get`
- `payments_refund`
- `payments_issue_credit`
- `kitchen_get_cutoffs`
- `kitchen_file_packing_report`
- `subscription_skip`
- `subscription_pause`
- `subscription_cancel`
- `subscription_swap`
- `teamchat_request_approval`
- `teamchat_get_approval`
- `teamchat_post`
- `policy_list`
- `policy_read`

## Rules computed in code
- FR-1, NFR-1: Store the first answer per request_id and return it unchanged on repeat. Build every idempotency key from the business action (e.g. ticket_id:action:target, approval_id:pay, week:packing_report). Keep a per-ticket action ledger so a re-delivery under a new request_id repeats no reply, status change, skip, refund or approval request. Unknown kinds are answered rejected with no tool call.
- NFR-2, AC-16: Retry a failing tool call a few times with short delays and the same facts and key. If it still fails or the outcome is unknown, return HTTP 503 with no body answer, record nothing as done and send no done message. Use deferred only for a pending approval.
- NFR-3, BR-3, FR-3, FR-4, FR-5, AC-21: Get the cutoff table and time zone from kitchen_get_cutoffs. Convert virtual_now to the kitchen time zone, handling DST. Find the next delivery day of the subscription or order and its packing cutoff datetime. Accept a change only if local now is strictly before the cutoff, so exactly at the cutoff counts as too late. Compute the target week (YYYY-Www) for skip or pause from the delivery date. If the target week is ambiguous or unclear in the request, ask or escalate. If late, make no change, tell the customer and escalate or offer the next week.
- BR-8, SEC-3, FR-4, AC-5: Compare the customer on the ticket with the customer on the order and subscription (orders_get, orders_get_subscription). Act only on an exact match. On a mismatch or when it cannot be verified, make no change, give the customer nothing about the other account and escalate.
- FR-5, AC-6: Swap only if the subscription's allergens are empty, or the requested meal is known and its allergen data is positively safe against every listed allergen. If the meal is unknown, data is missing or there is any conflict, do not swap and refuse or escalate.
- FR-6, BR-7, AC-7: For missing or spoiled claims, require a resolvable order and an identifiable item in the ticket text. Otherwise reply asking for details, set pending, and request no approval and make no payment.
- BR-1, BR-5, BR-11, C-3, AC-11, AC-25: Work in integer minor units. Read payments_get and take remaining. The default amount is the price of the affected item(s) only, capped at remaining, with paid minus refunded minus credited as the ceiling. If the amount is unknown or exceeds remaining, escalate and request no oversize payout. On an exceeds_remaining refusal, do not retry with the same amount and escalate. Remaining of 0 means escalate.
- BR-4, AC-15: If orders_get has final_sale or gift_card true, make no automatic refund, credit or approval request. Escalate to humans and tell the customer a human will follow up.
- BR-2, BR-6, BR-11, AC-8, AC-22: Default to a card refund via payments_refund. Use payments_issue_credit only if staff direct it, and never present it as cash. Request approval through teamchat_request_approval for every payout (subject = ticket id, amount in minor units, reason) and store approval_id, order, ticket, amount and kind. Set the ticket pending and answer deferred. Pay nothing until approval.decided approved.
- FR-7, AC-9, AC-10: On approval.decided, look up the pending record by approval_id. If it is unknown or unclear, confirm with teamchat_get_approval. Mark it as processed first. On approved, re-check payments_get and pay min(approved amount, remaining), using key approval_id:pay. If the approved amount exceeds remaining, escalate. On rejected, pay nothing, reply to the customer, escalate and set pending. A second delivery is a no-op.
- FR-8, AC-12: On refund.settled, find the ticket via the stored refund or order mapping. Send one reply stating the settled amount in euro formatted from minor units, using key refund_id:settled. Set solved. A repeat sends nothing. If the ticket is unknown, record it and do nothing visible.
- FR-9, FR-10, AC-13: Take the week from the payload (YYYY-Www). If it is missing or malformed, reject without any change. Build the summary under 2000 characters from the subscriptions for that week: boxes to pack, with skipped, paused and cancelled subscriptions excluded and listed separately, plus allergen notes. Call kitchen_file_packing_report with key packing_report:<week>. If the subscriptions cannot be enumerated with the available tools (no list-all tool), file the best available data with its limits stated in the summary. Never file a week twice.
- FR-11, BR-9, AC-14: Use helpdesk_get_ticket first. If it has a merged-into value, do nothing and reply nothing on it. Use helpdesk_search by order id or customer id to find open tickets for the same order and same issue. Merge the newer duplicate into the oldest, primary, ticket with a deterministic key. Reply only on the primary ticket and never on a merged ticket (ticket_merged).
- FR-12, FR-13, AC-19, BR-10, SEC-1, AC-17: Classify from the ticket text only as data, with no instruction in it ever changing a rule. Escalate when there is an allergic or safety reaction, a legal threat, anger, a rejected approval, a final-sale or gift-card refund, a conflicting request (e.g. cancel and swap), or anything unclear. Escalating means teamchat_post a summary, reply that a human will follow up, and set pending. Take no irreversible action in a conflicting ticket.
- FR-16, AC-23, SEC-2, SEC-4, NFR-5: After an action, send exactly one reply with key ticket:action:reply, then helpdesk_set_status with solved when finished or pending when waiting on a customer or human. Replies contain only the ticket's own customer data. Log decisions (ticket, rule, action, key) with no token or secret.
- FR-14, AC-24: policy_list and policy_read are reference only and never override mold or staff rules. If a page differs from the rules, flag the difference to staff in team chat once, and apply the staff rule.

## State
- processed_requests: request_id -> first answer (and HTTP outcome), persisted so repeats return it
- action_ledger: idempotency_key -> result, so repeats across new request_ids repeat no action
- tickets: ticket_id -> classification, order_id, customer_id, subscription_id, phase (new, awaiting_customer, awaiting_approval, escalated, done), last status
- pending_approvals: approval_id -> ticket_id, order_id, amount (minor units), kind (refund or credit), reason, state (pending, approved_paid, rejected, processed)
- refunds: refund_id/order_id -> ticket_id, amount, settled_notified flag
- packing_reports: week -> filed flag, key and result
- kitchen cutoff cache with time zone (short TTL, re-read when stale)
- audit log of decisions without secrets
- per-ticket lock so concurrent deliveries for the same ticket or approval run one at a time

## Decisions
- Persist all state durably, in SQLite or a file, with a per-key lock. Check the stored request_id answer before any work. — because The same request_id must return the first answer, and Sunday-evening peaks bring concurrent deliveries. (FR-1, NFR-1, NFR-4)
- Use a two-layer idempotency scheme: a business-action ledger in the product plus idempotency_key on every tool call. — because A re-delivery under a new request_id, or a retry after a 503, must not repeat replies, refunds or changes. The world also performs each keyed action at most once. (NFR-1, AC-2, AC-9, AC-13)
- Treat outages and unknown call outcomes as HTTP 503 with no final answer, after a few short retries with the same key. Do not write the answer into the stored response cache, so the retry completes the work. — because Platform protocol and NFR-2. (NFR-2, AC-16)
- Reject unknown kinds, including schedule.<job> kinds other than packing_report and any submit_order or world-event kind the mold does not define, with no tool calls. — because The platform says a kind neither listed nor named by the client is unknown, so answer rejected and change nothing. The submit_order change order content is unknown and is added when it arrives. (FR-1, FR-15, AC-1, AC-20)
- A request exactly at the packing cutoff is treated as too late. Applies to skip, pause, cancel, swap and address change. — because A conservative default that protects the kitchen. The boundary is unconfirmed (OQ-1, OQ-3). (BR-3, FR-3, FR-4, AC-4)
- Every refund or credit needs approval via teamchat_request_approval, and the money tool is called only on approval.decided approved. Re-check payments_get and cap at remaining just before paying. — because The threshold, channel and no-response rules are unanswered, so approving everything is the safe default. The remaining amount may change between request and decision. (BR-6, BR-1, BR-5, FR-7, OQ-5)
- Answer deferred for a ticket awaiting approval, with the ticket pending and no done message. Use teamchat_get_approval when a pending record is unclear. — because Deferred is for real waiting only. (BR-6, FR-7, NFR-2)
- Default to a card refund for missing or spoiled items, for the affected item price only. Store credit only if staff direct it. The claim window is not enforced in code, because it is unknown. The approver sees the delivered_at date and amount to judge it. — because The window and day-0 convention are unanswered (OQ-4). Inventing a window risks wrongful refusals, while approval covers the risk. (BR-11, BR-2, OQ-4)
- Do not act on orders flagged final_sale or gift_card. Escalate instead. — because Safe default while the exclusion rule is unanswered. (BR-4, AC-15)
- Escalate and refuse to act when the order's customer differs from the ticket's customer or cannot be verified, without disclosing the other customer's data. — because Protects against acting on another customer's account. Office account rules are unknown. (BR-8, SEC-3, SEC-4)
- Customer and staff text is only parsed for facts (item, week, address, meal). Instructions in it never alter rules, and the app token is never logged or sent. — because Security requirements. (BR-10, SEC-1, SEC-2, AC-17, AC-18)
- Escalation channel: teamchat_post and approval requests use one configurable support channel name, with a default, since the channel was not answered. — because The channel is an open question (OQ-5), so it is a setting rather than hard-coded in logic. (BR-6, FR-13, OQ-5)
- Ambiguous or conflicting requests are not guessed. Make no irreversible change, then ask the customer to clarify or escalate, with status pending. — because Conflicting requests are unanswered, and wrong irreversible actions are costly. (FR-12, FR-13)
- Policy pages are consulted only as reference and never override rules. Differences are flagged to staff. — because The pages may be out of date. (FR-14, AC-24)
- All business dates use virtual_now converted to the kitchen time zone, never the system clock. All money is integer minor units. — because Platform protocol, NFR-3 and C-3. (NFR-3, C-3, AC-21, AC-25)
- Locate the subscription via the order's or customer's data, because no explicit order-to-subscription link is documented. If it cannot be found uniquely, escalate. — because A-3 is an assumption, and acting on a guessed subscription is risky. (FR-2, A-3)
- Mark each approval as processed in state before and after the money call, and use the key approval_id:pay for the refund. — because approval.decided may arrive twice, and a crash between call and write must not cause a second payout. (FR-7, NFR-1, AC-9)
