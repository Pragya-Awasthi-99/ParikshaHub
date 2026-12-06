# ADR-012: Strong-Level Operational Resilience, Centre Cancellation, Objections & Reliable Notifications

- **Status**: Accepted
- **Date**: 2026-12-06
- **Scope**: Level 2 Strong Submission (Scenarios 3, 5, 9, 11, 12, 13, 16)

## Context
With the 5 mandatory Priority 1 workflows verified, the platform needed full production-grade reliability across Priority 2 operational contingencies: mid-scoring worker crashes at 300k scale, scheduled simultaneous result release under scoring outage, corrupt OMR isolation, 900-candidate centre cancellations, urgent photo-triggered card priority jumps, 12k-scale ₹100 objection payments with single refunds, and rate-limited (`100 SMS/sec`) silent-drop notification recovery.

## Decisions
1. **Chunked Resumable Scoring (`evaluation-service`)**:
   - `ScoringAndNormalisationService` persists incremental `ScoringJob` progress (`lastScoredSheetId`, `scoredSheets`) across configurable chunks (`chunkSize`, `chunkDelayMs`), using `skipDuplicates` / `UNIQUE(answer_sheet_id, answer_key_id)` and `UNIQUE(answer_sheet_id, key_version)`.
   - On `evaluation-worker` restart after `SIGKILL`, `resumeIncompleteScoringJobs` continues strictly from remaining unscored sheets without gaps, overwrites, or duplicate scores.
2. **Corrupt Sheet Isolation & Alerting (`evaluation-service` & `@parikshahub/shared`)**:
   - `validateImageStructure` validates PNG/JPEG container structure (`IHDR`/`IEND` or `FFD8`/`FFD9`). Corrupt bytes throw `CorruptSheetError`, raising persistent `OperatorAlert` rows (`acknowledged` workflow) and triggering RabbitMQ `.permanent` immediate dead-lettering (`{ maxRetries: 2 }`) so healthy uploads proceed uninterrupted while blocking premature normalisation (`409`).
3. **Scheduled Publication Gate & Independent Redis Read Model (`result-service`)**:
   - Releases promote from `SCHEDULED` to `PUBLISHED` via a 2-second worker sweep (or `/internal/results/publish-due`) evaluated against `InjectableClock`, validating `REVISED` stage and optional `expectedCohortCount`.
   - Candidate lookups cache `res:roll-scope:<rollNumber>` and `res:roll:<pubId>:<roll>` in Redis (`ioredis`) so lookups remain 100% available when `evaluation-service` is stopped.
4. **Partial Centre Cancellation & Priority Queueing (`examination-service`, `application-service`)**:
   - `cancelCentreAndReallocate` atomically cancels only allocations at the closed centre, executes `allocateSeatsDeterministically` against remaining capacity (preserving `groundFloor` & `scribe` quotas), invalidates old cards/QR tokens, issues `CENTRE_REISSUE` cards at `PRIORITY_LEVELS.URGENT`, and emits `CENTRE_CANCELLED` outbox events without touching unaffected allocations.
   - `APPLICATION_PHOTO_UPDATED` outbox events carry priority `9`, preempting active `priority=1` bulk queues and recording `photoKeyUsed` + `photoSha256` on reissued cards.
5. **Objection ₹100 Payments & Single Refunds (`application-service`, `evaluation-service`)**:
   - `ObjectionPayment` enforces `CHECK (amount_inr = 100)` + `UNIQUE(objection_id)` + `UNIQUE(idempotency_key)` with PostgreSQL row-locked `updateMany` claim inside `$transaction` to guarantee a single gateway capture under concurrent clicks.
   - Upholding an already-paid objection emits `OBJECTION_UPHELD` to `q.app.objection-refund` (`maxRetries: 4`), driving `POST /simulators/payment/refund` (`ObjectionRefund.objectionId @unique`, `CHECK (amount_inr = 100)`) and emitting `OBJECTION_REFUNDED`. Rejected or unpaid objections never refund.
6. **Notification Rate Limiting, Silent-Drop Detection & WhatsApp Fallback (`notification-service`)**:
   - `NotificationDelivery` enforces `UNIQUE(candidate_id, event_type, reference_id, channel)`.
   - `NotificationService` paces outbound SMS at ~90% of `SMS_RATE_LIMIT_PER_SEC` with `429` `retryAfterMs` backoff, polls `/simulators/sms/receipts/query` after `SMS_RECEIPT_WAIT_MS`, and uses an atomic `updateMany(status = 'SENT_UNCONFIRMED' -> 'FAILED_FALLBACK')` claim + pre-inserted `'WHATSAPP'` ledger row before falling back to WhatsApp only for unconfirmed recipients.

## Consequences
- Zero cross-service DB queries; all side effects compose cleanly over transactional outboxes and deduplicated queues.
- Remaining Level 3 scenarios (`6, 8, 14, 15, 17, 18`) remain explicitly isolated as Planned future milestones.
