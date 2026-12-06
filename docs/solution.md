# ParikshaHub — Solution Document

> **Note**: This document tracks derived requirements, conflicts, architectural decisions, and scenario status from foundation through final delivery.

## 1. Architecture Overview

```mermaid
flowchart LR
  Web["React + Vite + Nginx (8080)"] --> AppSvc["application-service (4001)"]
  Web --> ExamSvc["examination-service (4002)"]
  Web --> EvalSvc["evaluation-service (4003)"]
  Web --> ResSvc["result-service (4004)"]
  Web --> NotifSvc["notification-service (4005)"]

  AppSvc --> AppDB[("app_db")]
  ExamSvc --> ExamDB[("exam_db")]
  EvalSvc --> EvalDB[("eval_db")]
  ResSvc --> ResDB[("result_db")]
  NotifSvc --> NotifDB[("notify_db")]

  AppSvc <-->|"Outbox / Topic Events"| RMQ["RabbitMQ (Topic + Priority + DLX)"]
  ExamSvc <-->|"Outbox / Consume"| RMQ
  EvalSvc <-->|"Outbox / Consume"| RMQ
  ResSvc <-->|"Outbox / Consume"| RMQ
  NotifSvc <-->|"Consume"| RMQ

  RMQ --> ExamW["examination-worker (scalable)"]
  RMQ --> EvalW["evaluation-worker (scalable)"]
  RMQ --> NotifW["notification-worker (scalable)"]

  ExamSvc --> S3[("RustFS S3")]
  EvalSvc --> S3
  ResSvc --> Redis[("Redis Read Cache & Clock")]
  NotifW --> Sim["External Simulators (4010)"]
  AppSvc --> Sim
```

## 2. Derived Requirements, Conflicts & Decisions

1. **Duplicate Payment Prevention (ADR-002 / Architecture Rule)**: Duplicate payment captures are prevented before capture via idempotency keys, single-active-intent locks, and DB uniqueness constraints rather than relying on post-hoc refunds. Gateway callback vs. status-query disagreements are resolved via reconciliation without issuing duplicate charges.
2. **Seat Capacity Validation (Scenario 2 & 3)**: Capacity validation verifies total centre-shift seats and accessibility quotas (ground-floor, scribe) against demand before allocation rather than reserving an arbitrary fixed percentage (e.g. 10%). Cancellations relocate affected candidates deterministically without disturbing unaffected allocations.
3. **Public QR Privacy (Invariant 8 & 10)**: Public QR verification returns only non-PII validity status (`valid`, `status`, `cardVersion`, `centreCode`, `shiftCode`). Candidate PII, photos, and answer sheets remain strictly restricted.
4. **Notification Throughput Limitation (Scenario 13)**: A single SMS vendor capped at `100 msg/sec` can send at most `180,000` messages in 30 minutes, vs. `900,000` result notifications required within 30 minutes (`2.5 hours` over SMS alone). ParikshaHub documents this physical bottleneck and handles it with token-bucket rate limiting, WhatsApp routing/overflow, and silent-drop fallback without per-channel duplicates.
5. **Testing Controls Isolation**: Virtual clock (`/internal/clock/*`) and simulator fault-injection (`/internal/faults/*`) routes are disabled unless `ENABLE_TEST_CONTROLS=true` and requests carry a matching `X-Test-Control-Token`. Never exposed to or embedded in the frontend portal.
6. **Genuine JWT Authentication & Non-Synthetic OMR Rejection (ADR-011)**: All candidate and staff actions authenticate via server-signed HS256 JWT (`parikshahub_session` `HttpOnly` cookie or `Authorization: Bearer`); client-forged identity/role headers are rejected (`401`/`403`). Uploaded answer sheets lacking `ParikshaHubOMR=grid-v1` optical markings are flagged `REQUIRES_REVIEW` without scoring and block normalisation (`409`) until resolved.

## 3. Decision Records Index

- [ADR-001: Service Boundaries and Isolated Databases](decisions/ADR-001-service-boundaries-and-isolated-databases.md)
- [ADR-002: RabbitMQ, Transactional Outbox, and Idempotent Consumers](decisions/ADR-002-rabbitmq-outbox-and-idempotent-consumers.md)
- [ADR-003: Node.js 22 LTS and Prisma Stack](decisions/ADR-003-nodejs-22-lts-and-prisma-stack.md)
- [ADR-004: Virtual Clock and Simulator Authorization](decisions/ADR-004-virtual-clock-and-simulator-authorization.md)
- [ADR-005: Public QR Privacy and Notification Throughput](decisions/ADR-005-qr-privacy-and-notification-throughput.md)
- [ADR-006: Payment Idempotency, Timeout Handling, and Conflict Reconciliation](decisions/ADR-006-payment-idempotency-and-reconciliation.md)
- [ADR-007: Deterministic Seat Allocation Algorithm and Capacity Protection](decisions/ADR-007-deterministic-seat-allocation.md)
- [ADR-008: Crash-Resilient Admit Card Generation, Object Storage, and QR Privacy](decisions/ADR-008-admit-cards-object-storage-and-crash-recovery.md)
- [ADR-009: Resumable and Duplicate-Safe Answer Sheet Ingestion](decisions/ADR-009-resumable-deduplicated-sheet-ingestion.md)
- [ADR-010: Versioned Answer Key Scoring, Normalisation, and Publication Gate](decisions/ADR-010-versioned-scoring-normalisation-and-publication-gate.md)
- [ADR-011: Server-Verified JWT Cookie Auth, Strict OMR Grid Rejection, and Routed Institutional Portal](decisions/ADR-011-jwt-cookie-auth-omr-rejection-and-routed-ui.md)

## 4. Scenario Status Matrix

| Scenario | Status | Notes |
|---|---|---|
| `smoke` (Foundation) | Implemented & Verified | Verifies readiness, DB isolation, Redis clock sync, and gated fault controls |
| 1 (Payment reliability) | Implemented & Verified | ₹500 fee / `SC`/`ST`/`PWD` waiver (engineering assumption per ADR-006), idempotency, `PENDING_GATEWAY` timeout hold, 1hr virtual-clock delayed callback dedup, conflict reconciliation, Outbox (`tests/integration/scenario1.test.ts`, `--scenario 1 --seed 42`) |
| 2 (Deterministic seat allocation) | Implemented & Verified | Multi-round `(pref 1..3, submittedAt, applicationId)` engine, accessibility preservation, DB `CHECK`/`UNIQUE` + advisory lock, background worker (`tests/integration/scenario2.test.ts`, `--scenario 2 --seed 42`, and 900k-applicant scale test in `tests/scale/allocation-900k.test.ts`: 3.86s / 2.59s) |
| 4 (Crash-resilient admit card generation) | Implemented & Verified | S3 photo upload, `pdfkit`+`qrcode` PDFs in RustFS S3 (`PUBLIC_VERIFY_BASE_URL/verify/:qrToken`), ack-after-commit, partial unique index, live `docker kill` recovery (`tests/integration/scenario4.test.ts`, `--scenario 4 --seed 42`, and 900k state-recovery + 50-PDF benchmark in `tests/scale/admit-cards-900k.test.ts`) |
| 7 (Resumable & duplicate-safe sheet ingestion) | Implemented & Verified | Scanning hub PNG generator (`simulators`), resumable `UploadBatchSession` + byte-chunk staging (`SheetChunkStaging`), SHA-256 + magic-byte validation, HTTP roll resolution (`resolve-rolls`), `UNIQUE(roll_number)` & manifest deduplication, RustFS S3 (`parikshahub-sheets`), and `evaluation-worker` verification (`tests/integration/scenario7.test.ts`, `--scenario 7 --seed 42`) |
| 10 (Revised key, re-scoring & normalisation) | Implemented & Verified | PNG `grid-v1` OMR extraction (`omr.ts`) rejecting non-grid sheets to `REQUIRES_REVIEW` (`409` norm block), 150-question versioned keys (`PROVISIONAL` -> `REVISED`), `+1 / -0.25 / 0 / dropped +1` + multi-correct, cross-shift completeness gate, population Z-score normalisation + zero-SD fallback, tie-breaking, per-question diffs, unpublished preview guard, and `result-service` release gate (`tests/integration/scenario10.test.ts`, `--scenario 10 --seed 42`) |
| Integrated Portal UI & Cookie Auth | Implemented & Verified | Multi-route React portal (`/`, `/login`, `/candidate`, `/verify/:qrToken`, `/controller`, `/scanning-hub`, `/evaluation`, `/ops`) backed by `HttpOnly` JWT cookies (`tests/integration/portal-e2e.test.ts`) |
| 3, 5–6, 8–9, 11–18 (Remaining Scenarios) | Planned | Prioritized in Phases 2–4 (All 5 Priority-1 MVP scenarios 1, 2, 4, 7, 10 Implemented & Verified) |
