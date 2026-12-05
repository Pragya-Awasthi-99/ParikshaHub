# ADR-006: Payment Idempotency, Timeout Handling, and Conflict Reconciliation

## Status
Accepted (Implemented & Verified in Scenario 1)

## Context
The examination fee is ₹500 with full waivers for eligible applicants. Payment gateways can time out after capturing funds, send duplicate or hours-late callbacks, and return conflicting results between asynchronous callbacks and synchronous status queries. Double captures must be prevented at capture/intent time rather than relying on post-hoc refunds.

## Decision
1. **Fee Waiver Policy (Engineering Assumption)**: Because the assessment brief specifies *"with a full waiver for eligible applicants"* without enumerating categories, ParikshaHub explicitly assumes applicants in `SC`, `ST`, or `PWD` categories receive a full ₹500 waiver (`feeAmountInr = 0`) and confirm immediately upon submission with `paymentMode = 'WAIVER'`; `GENERAL`, `OBC`, and `EWS` pay ₹500. This mapping is isolated in `isFeeWaiverEligible()` and can be adjusted without schema changes.
2. **Row-Locked Intent Reservation + Partial Unique Index**: Before calling the gateway, `application-service` locks the `applications` row (`SELECT ... FOR UPDATE`), checks `idempotency_key`, and enforces a PostgreSQL partial unique index (`payment_intents_one_active_or_captured_per_app_idx` over statuses `INITIATED`, `PENDING_GATEWAY`, `CAPTURED`, `DISPUTED`). No second active or captured intent can exist even under concurrent retries with different `Idempotency-Key` headers.
3. **Hold `PENDING_GATEWAY` on Timeout**: On HTTP timeout / `504`, `PaymentIntent` remains `PENDING_GATEWAY` and never triggers another `/charge` call. Subsequent retries query gateway status (`/reconcile`) instead of charging again.
4. **Capture-Wins Reconciliation**:
   - Duplicate callbacks (whether matching `callbackDeliveryId` or arriving later with a new ID after `CAPTURED`) are logged as `DEDUPLICATED` without re-emitting `outbox_events`.
   - A `FAILED` callback never marks an intent `FAILED` unilaterally; it triggers a gateway status query. If the status query reports `CAPTURED`, the intent reconciles to `CAPTURED` (`CONFLICT_CALLBACK_FAILED_STATUS_CAPTURED_RECONCILED`). If already `CAPTURED` and status query reports `FAILED`, the intent stays `CAPTURED` with an audit note so no second charge is ever allowed.

## Alternatives Considered
1. **Allowing multiple gateway attempts on timeout and refunding duplicates**: Violates the requirement to prevent duplicate captures up front and risks double-debiting candidates.
2. **Trusting `Idempotency-Key` header alone**: Fails if a candidate opens two browser tabs or retries with a fresh client-generated key.

## Trade-offs & Limitations
- If a candidate's network drops and the gateway status API is temporarily unreachable, the intent remains `PENDING_GATEWAY` until either the callback arrives or reconciliation runs, blocking a premature second payment attempt.
- Currently, reconciliation runs inline on payment retry, `FAILED` callback, and `POST /api/v1/payments/:intentId/reconcile`; a scheduled background sweep for orphaned `PENDING_GATEWAY` intents can be added cleanly in operations hardening.
