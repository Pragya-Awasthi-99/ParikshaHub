# ADR-008: Crash-Resilient Admit Card Generation, Object Storage, and QR Privacy

## Status
Accepted (Implemented & Verified in Scenario 4)

## Context
Admit card generation must issue one PDF per allocated candidate containing candidate details, photo, roll number, centre, shift, and a scannable QR code, surviving worker crashes mid-batch without gaps or duplicates. Files must live in S3-compatible object storage (not PostgreSQL), candidate downloads must enforce ownership privacy (Invariant 10), and public QR verification must expose no PII.

## Decision
1. **Pure-JS PDF + QR Rendering (`pdfkit` + `qrcode`)**: Chosen over headless Chromium / Puppeteer to keep container images lightweight (`node:22-alpine`), avoid browser process leaks, and render ~83.6 real PDF+QR cards/sec per worker (~4.6 KB/card).
2. **S3-Compatible Object Storage (`rustfs/rustfs:latest`)**: Candidate photos are uploaded to `parikshahub-photos` and generated PDFs are stored deterministically in `parikshahub-admit-cards` (`admit-cards/{applicationId}/v{cardVersion}.pdf`), making S3 `PutObject` idempotent across retries.
3. **Database State Machine + Ack-After-Commit**:
   - `admit_cards` enforces `UNIQUE (application_id, card_version)` and partial unique index `admit_cards_one_active_per_app_idx` over `('PENDING', 'ISSUED')`.
   - `examination-worker` uses `prefetch = 5`, skips cards already `ISSUED`, uploads to S3 first, commits `status = 'ISSUED'` in PostgreSQL (`FOR UPDATE`), and acknowledges RabbitMQ (`ch.ack`) **only after** commit. If a worker is `SIGKILL`ed, RabbitMQ automatically requeues unacked messages.
4. **Live Progress Without Hot-Row Contention**: Batch progress (`issuedCount`, `pendingCount`) is aggregated from `admit_cards` status counts (`GROUP BY status`) instead of incrementing a single shared counter row on every card.
5. **Candidate Download Isolation & Non-PII QR**:
   - Photo and admit card downloads require matching `X-Candidate-Id` (or authorized `X-Test-Control-Token`), returning `403` to other candidates.
   - `GET /api/v1/examination/admit-cards/verify/:qrToken` returns only `{ valid, status, cardVersion, rollNumber, centreCode, shiftCode }`.

## Alternatives Considered
1. **Storing PDFs in PostgreSQL `bytea`**: Bloat WAL/backups and violates architecture requirement.
2. **Headless Chrome HTML-to-PDF**: Heavy memory footprint (~300MB+ per worker) and lower throughput.

## Trade-offs & Limitations
- Current candidate ownership check uses `X-Candidate-Id` until full JWT authentication/RBAC is added (tracked in `PROJECT_STATUS.md`).
- Full 900,000-card generation at 83.6 PDFs/sec/worker requires ~3 hours on 1 worker or ~18 minutes across 10 workers; therefore the 900k test verifies 900k job-state crash recovery in memory and benchmarks 50 real PDF renders, while live worker `docker kill` recovery was verified with 80 and 100 real PDFs in RustFS S3.
