# ParikshaHub — Event & Queue Catalogue

## 1. Delivery Guarantees & Envelope Format

RabbitMQ provides **at-least-once** delivery; ParikshaHub achieves **effectively-once business state** by combining:
1. **Transactional Outbox** (`outbox_events` table committed atomically with domain state).
2. **Idempotent Consumers** (`processed_events(event_id, consumer_name)` primary key checked inside the consumer DB transaction).
3. **Domain Uniqueness Constraints** in PostgreSQL.

Every message uses the versioned envelope:

```json
{
  "eventId": "uuid-v4",
  "eventType": "domain.entity.action",
  "schemaVersion": 1,
  "correlationId": "uuid-or-trace-id",
  "causationId": "optional-parent-event-id",
  "occurredAt": "2026-12-06T10:00:00.000Z",
  "producer": "service-name",
  "aggregateId": "entity-id",
  "payload": {}
}
```

## 2. Exchanges, Queues & Retry/DLQ Rules

- **Primary Exchange**: `parikshahub.events` (`topic`, durable)
- **Dead-Letter Exchange**: `parikshahub.dlx` (`topic`, durable)
- Every queue `q.<domain>` binds a matching `q.<domain>.dlq` via `x-dead-letter-exchange: parikshahub.dlx` and `x-dead-letter-routing-key: q.<domain>`.
- Consumers enforce backpressure via `channel.prefetch(WORKER_PREFETCH)` and route malformed or exhausted messages (`nack(msg, false, false)`) to the DLQ without blocking healthy messages behind them.

## 3. Queue Topology

| Queue | Routing Keys | Priority Support | Consumer Worker |
|---|---|---|---|
| `q.exam.allocation` | `application.payment.confirmed`, `examination.centre.cancelled` | Standard | `examination-worker` |
| `q.exam.admit-card` | `examination.admit-card.requested`, `application.photo.updated` | `x-max-priority: 10` (priority `9` urgent, `1` bulk) | `examination-worker` |
| `q.eval.sheet-ingestion` | `evaluation.sheet.ingested`, `examination.attendance.recorded` | `maxRetries: 2`, `.permanent` DLQ | `evaluation-worker` |
| `q.eval.scoring` | `evaluation.answer-key.revised` | Chunked resumable scoring | `evaluation-worker` |
| `q.eval.objections` | `application.objection.paid`, `application.objection.refunded` | Standard | `evaluation-worker` |
| `q.app.objection-refund` | `evaluation.objection.upheld` | `maxRetries: 4` | `application-service` |
| `q.result.projection` | `evaluation.scoring.completed`, `evaluation.answer-key.revised` | Standard | `result-service` |
| `q.notify.dispatch` | `examination.admit-card.issued`, `examination.centre.cancelled`, `result.published`, `result.revised` | `maxRetries: 5` + WhatsApp fallback sweep | `notification-worker` |
| `q.notify.department` | `result.published`, `result.revised` | Standard | `notification-worker` |

## 4. Published Event Schemas

### `application.payment.confirmed` (`schemaVersion: 1`)
- **Producer**: `application-service` (committed atomically into `outbox_events` with `Application.status = 'CONFIRMED'`, claimed via `SELECT ... FOR UPDATE SKIP LOCKED`, and published by `OutboxRelay`).
- **Consumer**: `examination-worker` (`q.exam.allocation`, deduplicated via `processed_events(event_id, consumer_name)` into `eligible_applicants`).
- **Payload**:
```json
{
  "applicationId": "uuid",
  "applicationNumber": "PH2026-XXXXXXXX",
  "candidateId": "uuid",
  "paymentMode": "GATEWAY | WAIVER",
  "amountPaidInr": 500,
  "paymentIntentId": "uuid (optional for WAIVER)",
  "merchantTxnRef": "TXN-... (optional for WAIVER)",
  "gatewayTxnId": "GW-... (optional)",
  "districtPrefs": ["D01", "D02", "D03"],
  "requiresGroundFloor": false,
  "requiresScribe": false,
  "submittedAt": "2026-12-06T09:00:00.000Z",
  "confirmedAt": "2026-12-06T09:00:00.000Z"
}
```

### `examination.allocation.run-requested` (`schemaVersion: 1`)
- **Producer**: `examination-service` (`POST /api/v1/examination/allocations/run`).
- **Consumer**: `examination-worker` (`q.exam.allocation`), executing deterministic seat allocation under `pg_advisory_xact_lock`.
- **Payload**: `{ "allocationRunId": "uuid" }`

### `examination.seat.allocated` (`schemaVersion: 1`)
- **Producer**: `examination-service` / `examination-worker` upon completing an `AllocationRun`.
- **Payload**: `{ "allocationRunId": "uuid", "totalApplicants": 3000, "allocatedCount": 3000, "unallocatedCount": 0, "deterministicHash": "sha256-hex" }`

### `application.photo.updated` (`schemaVersion: 1`)
- **Producer**: `application-service` (`POST /api/v1/candidates/:id/photo`).
- **Consumer**: `examination-worker` (`q.exam.admit-card`), syncing `photoKey` to `eligible_applicants`.
- **Payload**: `{ "candidateId": "uuid", "photoKey": "candidates/<id>/<file>.png", "updatedAt": "iso8601" }`

### `examination.admit-card.requested` (`schemaVersion: 1`)
- **Producer**: `examination-service` (`POST /api/v1/examination/admit-cards/generate`).
- **Consumer**: `examination-worker` (`q.exam.admit-card`, `x-max-priority: 10`, `prefetch: 5`).
- **Payload**: `{ "admitCardId": "uuid", "batchRunId": "uuid", "applicationId": "uuid", "cardVersion": 1, "priority": 1 }`

### `examination.admit-card.issued` (`schemaVersion: 1`)
- **Producer**: `examination-worker` (committed in the same transaction as `AdmitCard.status = 'ISSUED'`).
- **Payload**: `{ "admitCardId": "uuid", "batchRunId": "uuid", "applicationId": "uuid", "candidateId": "uuid", "rollNumber": "PH26-...", "cardVersion": 1, "pdfS3Key": "admit-cards/.../v1.pdf", "issuedAt": "iso8601" }`

### `evaluation.sheet.ingested` (`schemaVersion: 1`)
- **Producer**: `evaluation-service` (`POST /api/v1/evaluation/batches/:batchId/sheets` or `POST .../commit` when a canonical `AnswerSheet` is stored for the first time; duplicate uploads do not emit a new event).
- **Consumer**: `evaluation-worker` (`q.eval.sheet-ingestion`), verifying S3 object bytes, SHA-256 checksum, and PNG/JPEG magic bytes before marking `ingestionStatus = 'INGESTED'`.
- **Payload**: `{ "answerSheetId": "uuid", "batchSessionId": "uuid", "rollNumber": "PH26-...", "s3Bucket": "parikshahub-sheets", "s3Key": "sheets/...png", "imageSha256": "sha256-hex", "centreCode": "S7-...", "shiftCode": "SHIFT_1" }`

### `evaluation.answer-key.revised` (`schemaVersion: 1`)
- **Producer**: `evaluation-service` (`POST /api/v1/evaluation/answer-keys` or `POST /api/v1/evaluation/answer-keys/revise`, covering both `PROVISIONAL` v1 and `REVISED` v2+ key releases).
- **Consumer**: `evaluation-worker` (`q.eval.scoring`), scoring all `INGESTED` sheets in `(scope, shiftCode)` idempotently against that `answerKeyId`.
- **Payload**: `{ "scope": "GLOBAL", "shiftCode": "SHIFT_1", "answerKeyId": "uuid", "keyVersion": 2, "stage": "REVISED", "revisionReason": "...", "scoringJobId": "uuid" }`

### `evaluation.scoring.completed` (`schemaVersion: 1`)
- **Producer**: `evaluation-service` / `evaluation-worker` upon completing a cross-shift completeness-verified `NormalisationRun`.
- **Consumer**: `result-service` (`q.result.projection`), staging `ResultPublicationRun` + `CandidateResultRecord` rows in `result_db` (`status = 'STAGED'`, unpublished).
- **Payload**: `{ "scope": "GLOBAL", "normalisationRunId": "uuid", "normalisationVersion": 2, "stage": "REVISED", "totalSheets": 4, "overallMean": 85.2, "overallStdDev": 12.1, "shiftCodes": ["SHIFT_1", "SHIFT_2"], "answerKeyVersions": { "SHIFT_1": 2, "SHIFT_2": 2 } }`

### `result.published` (`schemaVersion: 1`)
- **Producer**: `result-service` (`POST /api/v1/results/publications/publish` when `stage === 'REVISED'` and `clock.now() >= publishAt`).
- **Payload**: `{ "publicationRunId": "uuid", "scope": "GLOBAL", "normalisationRunId": "uuid", "normalisationVersion": 2, "totalCandidates": 4, "publishedAt": "iso8601" }`

## 5. Department Webhook Verification

Department notifications are signed with `HMAC-SHA256` using a shared secret in the `X-ParikshaHub-Signature` header (`hex` digest of the JSON request body) so departments verify authenticity and reject forged payloads.
