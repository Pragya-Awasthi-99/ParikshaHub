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
- [ADR-012: Strong-Level Operational Resilience, Centre Cancellation, Objections & Reliable Notifications](decisions/ADR-012-strong-level-resilience-cancellation-and-notifications.md)

## 4. Scenario Status Matrix

| Scenario | Status | Notes |
|---|---|---|
| `smoke` (Foundation) | Implemented & Verified | Verifies readiness, DB isolation, Redis clock sync, and gated fault controls |
| 1 (Payment reliability) | Implemented & Verified | ₹500 fee / `SC`/`ST`/`PWD` waiver (engineering assumption per ADR-006), idempotency, `PENDING_GATEWAY` timeout hold, 1hr virtual-clock delayed callback dedup, conflict reconciliation, Outbox (`tests/integration/scenario1.test.ts`, `--scenario 1 --seed 42`) |
| 2 (Deterministic seat allocation) | Implemented & Verified | Multi-round `(pref 1..3, submittedAt, applicationId)` engine, accessibility preservation, DB `CHECK`/`UNIQUE` + advisory lock, background worker (`tests/integration/scenario2.test.ts`, `--scenario 2 --seed 42`, and 900k-applicant scale test in `tests/scale/allocation-900k.test.ts`: 3.86s / 2.59s) |
| 4 (Crash-resilient admit card generation) | Implemented & Verified | S3 photo upload, `pdfkit`+`qrcode` PDFs in RustFS S3 (`PUBLIC_VERIFY_BASE_URL/verify/:qrToken`), ack-after-commit, partial unique index, live `docker kill` recovery (`tests/integration/scenario4.test.ts`, `--scenario 4 --seed 42`, and 900k state-recovery + 50-PDF benchmark in `tests/scale/admit-cards-900k.test.ts`) |
| 7 (Resumable & duplicate-safe sheet ingestion) | Implemented & Verified | Scanning hub PNG generator (`simulators`), resumable `UploadBatchSession` + byte-chunk staging (`SheetChunkStaging`), SHA-256 + magic-byte validation, HTTP roll resolution (`resolve-rolls`), `UNIQUE(roll_number)` & manifest deduplication, RustFS S3 (`parikshahub-sheets`), and `evaluation-worker` verification (`tests/integration/scenario7.test.ts`, `--scenario 7 --seed 42`) |
| 10 (Revised key, re-scoring & normalisation) | Implemented & Verified | PNG `grid-v1` OMR extraction (`omr.ts`) rejecting non-grid sheets to `REQUIRES_REVIEW` (`409` norm block), 150-question versioned keys (`PROVISIONAL` -> `REVISED`), `+1 / -0.25 / 0 / dropped +1` + multi-correct, cross-shift completeness gate, population Z-score normalisation + zero-SD fallback, tie-breaking, per-question diffs, unpublished preview guard, and `result-service` release gate (`tests/integration/scenario10.test.ts`, `--scenario 10 --seed 42`) |
| Integrated Portal UI & Cookie Auth | Implemented & Verified | Multi-route `PublicLayout` vs role-isolated `DashboardLayout` (`/`, `/login`, `/register`, `/candidate`, `/verify/:qrToken`, `/controller`, `/scanning-hub`, `/evaluation`, `/ops`) backed by `HttpOnly` JWT cookies (`tests/integration/portal-e2e.test.ts`, `@parikshahub/web`) |
| 3 (Centre cancellation — 900 candidates) | Implemented & Verified | Partial reallocation without touching unaffected districts, accessibility preservation, QR invalidation, card reissue, and single `CENTRE_CANCELLED` notification (`tests/integration/scenario3.test.ts`, `--scenario 3 --seed 42`) |
| 5 (Priority admit card regeneration) | Implemented & Verified | Photo update (`APPLICATION_PHOTO_UPDATED` priority `9`) preempts bulk `priority=1` queue, invalidates old QR, embeds new photo SHA-256 (`tests/integration/scenario5.test.ts`, `--scenario 5 --seed 42`) |
| 9 (Answer key objections & single ₹100 refund) | Implemented & Verified | Duplicate-charge prevention (`UNIQUE` + row-locked claim), evaluator uphold/reject, transient refund `503` recovery (`OBJECTION_UPHELD` -> `OBJECTION_REFUNDED`), revised key linking (`tests/integration/scenario9.test.ts`, `tests/scale/objections-12k.test.ts` `12,000` objections) |
| 11 (Scoring worker crash recovery — 300k scale) | Implemented & Verified | Chunked resumable scoring checkpoints + `docker kill` mid-rescore recovery (`tests/integration/scenario11.test.ts`, `tests/scale/scoring-300k.test.ts` `300,000` sheets) |
| 12 (Scheduled result publication & outage lookup) | Implemented & Verified | `InjectableClock` release boundary, cohort completeness check (`409`), Redis read model tested with `evaluation-service` stopped (`tests/integration/scenario12.test.ts`, `tests/load/result-lookup-benchmark.test.ts`, `tests/load/result-lookups.k6.js`) |
| 13 (Notifications rate limit & silent-drop fallback) | Implemented & Verified | `100/sec` SMS pacing & `429` backoff, silent-drop WhatsApp fallback without duplicates (`NotificationDelivery`), 900k/100/s = `2.5h` SLA analysis (`tests/integration/scenario13.test.ts`) |
| 16 (Corrupt sheet handling & DLQ alerts) | Implemented & Verified | PNG/JPEG structural validation, immediate `.dlq` isolation without halting healthy sheets, `OperatorAlert` acknowledgement (`tests/integration/scenario16.test.ts`) |
| 6, 8, 14, 15, 17, 18 (Level 3 Scenarios) | **Planned** | Deferred out of Level 2 Strong Submission sprint to preserve scope discipline |

## 5. Known Bugs & Limitations

1. **Level 3 Scenarios Deferred (`6, 8, 14, 15, 17, 18`)**: Post-publication result revisions (`ResultRevision` + 24-hour department webhook outage replay), offline attendance out-of-order flagging, high-concurrency admit card download queue progress (`6`), manual review UI workflow (`8`), dual-version event upcasting (`17`), and merit-list rebuild CLI from history (`18`) remain planned for Level 3.
2. **SMS Single-Vendor Throughput Constraint (`100 msg/s`)**: A single SMS vendor limited to `100 msg/sec` requires `2.5 hours` for `900,000` notifications, which mathematically cannot meet a `30-minute` SLA without multi-vendor SMS aggregation (`>= 5` vendors) and portal/WhatsApp overflow (documented in [Operations](operations.md)).
3. **Host Tooling for CLI Test Suites**: While the full 14-container platform starts from a fresh clone with Docker alone, executing the Vitest/scenario-runner/k6 suites currently uses host `pnpm` (or an ephemeral Node 22 container with Docker socket access for worker-crash tests).
4. **Local Postgres Init Script Credentials**: `infra/postgres/init-dbs.sql` initializes local Compose DB roles with `*_pass_dev` on first empty volume creation; overriding DB passwords for production requires updating passwords in Postgres or pointing `*_DATABASE_URL` at managed PostgreSQL instances.
5. **Free-Tier Non-Docker Cloud Profile Scale Ceiling**: The consolidated single-process native runtime (`apps/cloud-runtime`, see [Cloud Deployment Guide](deployment-cloud.md)) fits within `512 MB` RAM (`~125.7 MB` RSS post-request) for functional demos with 5 isolated Neon DBs, `1` shared RabbitMQ TLS/TCP connection, `1` Upstash Redis TLS connection, and path-style S3, but sleeps after 15 minutes of Render Free HTTP inactivity and is unsuitable for `300k`/`900k`/`12k` scale runs without dedicated worker instances and `>= 2 GB` RAM.

## 6. AI Usage & Verification

- **Specification & Conflict Analysis**: AI assisted in decomposing the 10-page brief into the 18 scenarios, surfacing the `100 SMS/sec` vs. `30-min` SLA math gap, QR PII risks, and duplicate-payment prevention requirements.
- **Implementation & Documentation**: AI scaffolded the TypeScript monorepo, Prisma migrations, shared outbox/inbox/clock/auth primitives, React portal routes, ADRs, native `cloud-runtime` packaging, `100ms`-threshold loading primitives, and test harnesses.
- **Verification Discipline**: Every design claim and test result was checked against actual code, Prisma migration `0005` status, live container `/ready` checks, unit/property/integration/load runs, recorded `B01–B09` live probes, native `cloud-runtime` RSS/readiness checks, and observed Docker kill/stop fault injections without relying on unverified code generation.
