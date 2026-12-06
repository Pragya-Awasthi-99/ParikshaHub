# ADR-011: Server-Verified JWT Cookie Auth, Strict OMR Grid Rejection, and Routed Institutional Portal

- **Status**: Accepted
- **Date**: 2026-12-06
- **Deciders**: ParikshaHub Engineering
- **Related Invariants**: Invariant 4 (Zero Duplicate Scoring), Invariant 6 (Final-Key Completeness & Release Gate), Invariant 8 (Invalid QR Isolation), Invariant 10 (Candidate Isolation & Role Security)

## Context

Following verification of Scenarios 1, 2, 4, 7, and 10, three cross-cutting gaps remained before integrating the full ParikshaHub UI:
1. Temporary header-based authorization (`X-Candidate-Id`, `X-Admin-Role`) trusted client-supplied headers, leaving cross-candidate and administrative routes forgeable without server-side authentication.
2. `evaluation-service/src/omr.ts` fell back to deterministic SHA-256 response synthesis for PNGs lacking the `ParikshaHubOMR=grid-v1` bubble layout, which would allow arbitrary uploaded PNGs to be scored instead of flagged for manual review.
3. Public QR URLs pointed directly to `/api/v1/examination/admit-cards/verify/:qrToken` (raw JSON) instead of a human-readable verification web view, and all portal workflows lived inside a single monolithic page (`App.tsx`).

## Decisions

1. **Zero-Dependency HS256 JWT + `HttpOnly` Cookie Authentication (`@parikshahub/shared/auth.ts`, `application-service`)**:
   - `application-service` stores user credentials (`candidates.password_hash` and a `staff_users` table in `app_db` via migration `0003_auth_and_staff`) hashed with `crypto.scryptSync` and unique 16-byte salts.
   - `POST /api/v1/auth/register` (candidates) and `POST /api/v1/auth/login` (candidates and staff) issue HS256 JWTs signed with `AUTH_JWT_SECRET`, returned both in an `HttpOnly`, `SameSite=Lax` cookie (`parikshahub_session`) for browser portals and in the JSON `token` field (`Authorization: Bearer`) for CLI/API automation.
   - Four synthetic demo accounts are ensured idempotently on `application-service` boot (`demo.candidate@parikshahub.test`, `controller@parikshahub.test`, `scanner@parikshahub.test`, `evaluator@parikshahub.test`).
   - Protected routes across `application-service`, `examination-service`, `evaluation-service`, and `result-service` verify signed JWTs directly via `requireAuthRoles` / `assertJwtCandidateAccess`; forged `X-Candidate-Id` and `X-Admin-Role` headers are rejected with `401`/`403`. Internal `X-Test-Control-Token` remains reserved strictly for server-side test automation (`ENABLE_TEST_CONTROLS=true`) and is never bundled into `apps/web`.

2. **Strict OMR `grid-v1` Decoding & `REQUIRES_REVIEW` Gate (`evaluation-service`)**:
   - Removed the SHA-256 fallback in `extractOmrResponsesFromPng()`. Any uploaded answer sheet lacking a valid `ParikshaHubOMR=grid-v1` header or recognizable bubble grid returns `{ responses: null, reason }` (`manual-review` path).
   - `evaluation-worker` transitions unsupported/unreadable sheets to `ingestionStatus = 'REQUIRES_REVIEW'` without inserting any `sheet_scores` row.
   - `runNormalisation` rejects (`409 Conflict`) if any sheet in scope remains in `REQUIRES_REVIEW`, preventing premature result publication until unreadable sheets are resolved (Scenario 8 foundation).

3. **Environment-Configured Web Verification URLs (`PUBLIC_VERIFY_BASE_URL`)**:
   - QR codes embedded in admit card PDFs and `/api/v1/examination/admit-cards/by-application/:applicationId` resolve to `${PUBLIC_VERIFY_BASE_URL}/verify/${qrToken}` (defaulting to `http://localhost:8080`), while the public non-PII API remains `/api/v1/examination/admit-cards/verify/:qrToken`.

4. **Multi-Route Institutional UI (`apps/web`)**:
   - Replaced the monolithic page with `react-router-dom` role portals (`/` Landing, `/login`, `/candidate` 8-step application-to-result wizard, `/verify/:qrToken` non-PII verification, `/controller`, `/scanning-hub`, `/evaluation`, `/ops`) styled with an institutional deep-navy (`#142D4E`) and warm slate/beige palette (`#F5F0E6` / `#FAF9F6`), Lucide icons, responsive mobile layout, confirmation dialogs for irreversible actions, and IST timestamps.
