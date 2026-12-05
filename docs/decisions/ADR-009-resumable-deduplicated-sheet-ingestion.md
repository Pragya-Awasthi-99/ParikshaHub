# ADR-009: Resumable and Duplicate-Safe Answer Sheet Ingestion

- **Status**: Accepted
- **Date**: 2026-12-06
- **Deciders**: ParikshaHub Engineering
- **Related Scenario & Invariants**: Scenario 7, Invariant 4 (Zero Lost or Duplicate Answer Sheets), Invariant 7 (Strict DB Ownership)

## Context

Scanning hubs upload batches of candidate OMR/answer sheet scans from regional centres over intermittent network connections. Under partial failures and operator retries:
1. A network drop mid-batch or mid-file must not force re-uploading already committed sheets or lose sheets.
2. Re-submitting the same batch under a new key or from another scanning hub must not store duplicate canonical `AnswerSheet` records or process evaluation twice.
3. Network/storage corruption must be rejected via cryptographic digests (`SHA-256`) and image format validation.
4. `evaluation-service` must validate candidate roll numbers without querying `exam_db` directly.

## Decision

1. **Two-Level Resumable Upload Protocol**:
   - **Batch-session resume**: Scanning hubs initialize a batch with an idempotent client-assigned `batchKey` (`POST /api/v1/evaluation/batches/init`). Re-initializing an existing `batchKey` returns `200` with `resumed: true` and `uploadedRollNumbers[]` so hubs skip sheets already persisted in `sheet_upload_records`.
   - **Byte-level chunk staging**: For large or unstable transfers, hubs can upload fixed-size slices (`PUT /api/v1/evaluation/batches/:batchId/sheets/:rollNumber/chunks/:chunkIndex` into `sheet_chunk_staging` keyed by `UNIQUE(batch_session_id, roll_number, chunk_index)`) and finalize atomically via `POST .../commit`. Missing chunks return HTTP `409` listing `missingChunkIndices`.

2. **Checksum & Integrity Gate**:
   - Every sheet upload/commit includes `imageSha256`. `evaluation-service` rejects digest mismatches (`400`) and non-PNG/JPEG payloads before touching S3 or PostgreSQL.
   - Canonical bytes are persisted to RustFS S3 (`parikshahub-sheets`) and verified again asynchronously by `evaluation-worker` (`q.eval.sheet-ingestion`), which fetches the object back from S3, re-computes `SHA-256` and magic bytes, and transitions `ingestionStatus` to `INGESTED` (or `CORRUPT`).

3. **Batch & Sheet-Level Deduplication**:
   - **Canonical sheet constraint**: `answer_sheets` enforces `UNIQUE(roll_number)`. Duplicate uploads from retries (`UNIQUE(batch_session_id, roll_number)` in `sheet_upload_records`) or duplicate batches (`DEDUPLICATED_IN_BATCH` / `DEDUPLICATED_CROSS_BATCH`) increment `duplicateUploadCount` without emitting a second `evaluation.sheet.ingested` event or duplicating rows.
   - **Batch manifest detection**: `initBatchSession` compares `manifestSha256` against previously completed/ingested batches and increments `duplicateBatchHits`, surfacing `duplicateOfBatchId`.

4. **Strict DB Ownership (`HttpRollResolver`)**:
   - `evaluation-service` validates roll numbers synchronously over HTTP (`POST /api/v1/examination/allocations/resolve-rolls`) against `examination-service`, rejecting unallocated/fake roll numbers with `404`.

5. **Incremental Seat Allocation Support**:
   - `POST /api/v1/examination/allocations/run` accepts `{ incremental: true }`, allowing newly arrived/test cohorts to receive seats in remaining shift capacity without deleting existing allocations or resetting development state.

## Alternatives Considered

- **Direct browser/hub pre-signed S3 PUTs only**: Reduces API proxy traffic, but delays metadata, checksum, roll-number validation, and deduplication until after S3 writes complete. Session-backed chunk staging + API upload keeps S3 writes gated by validation and atomic outbox emission. In production at higher scale, pre-signed S3 multipart uploads paired with a server-side commit check remain a compatible upgrade path.
- **Cross-service read of `exam_db.seat_allocations`**: Violates Invariant 7 (`Strict DB Ownership`); rejected in favor of `resolve-rolls` HTTP API.

## Consequences

- Zero lost sheets across batch and byte-chunk interruptions; zero duplicate `AnswerSheet` rows across retries and duplicate-hub uploads.
- `sheet_chunk_staging` rows are cleaned up immediately inside the commit transaction, keeping staging table growth bounded to active incomplete chunk transfers.
