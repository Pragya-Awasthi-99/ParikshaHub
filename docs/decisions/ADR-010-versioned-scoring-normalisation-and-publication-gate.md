# ADR-010: Versioned Answer Key Scoring, Normalisation, and Publication Gate

- **Status**: Accepted
- **Date**: 2026-12-06
- **Deciders**: ParikshaHub Engineering
- **Related Scenario & Invariants**: Scenario 10, Invariant 4 (Zero Duplicate Scoring), Invariant 5 (Complete Score Provenance), Invariant 6 (Final-Key Completeness & Release Gate), Invariant 7 (Strict DB Ownership), Invariant 10 (Candidate Isolation)

## Context

In multi-shift competitive examinations, subject experts publish a 150-question provisional key per shift, incorporate upheld objections into a revised key (changing answers, accepting multiple valid choices, or dropping flawed questions), and re-score all candidate answer sheets. Last year's outage occurred because a revised key was applied to two shifts but missed on the third, and results leaked before final verification.

## Decisions

1. **Simulated OMR Extraction from S3 PNGs (`omr.ts`)**:
   - Scanning Hub sheets render a standardized 150-row × 5-column optical bubble grid (`tEXt` marker `ParikshaHubOMR=grid-v1`) directly into RGB PNG pixels.
   - `evaluation-worker` decompresses the S3 object's `IDAT` stream and reads pixel intensities per `(questionNo, option)` bubble rather than trusting JSON response fields. Non-grid PNG fixtures fall back deterministically to SHA-256 hash expansion.

2. **Immutable Score & Key Versioning (Invariant 4 & 5)**:
   - `answer_keys` stores immutable `(scope, shift_code, version)` rows (`PROVISIONAL` -> `REVISED`) with full 150-question rules (`correctOptions[]`, `isDropped`).
   - `sheet_scores` enforces `UNIQUE(answer_sheet_id, answer_key_id)` and `UNIQUE(answer_sheet_id, key_version)`. Publishing a revised key emits `evaluation.answer-key.revised` (`q.eval.scoring`) and inserts **new** `sheet_scores` rows (`skipDuplicates: true`), preserving provisional `v1` scores and per-question provenance (`s3_bucket`, `s3_key`, `image_sha256`, `answer_key_id`, `key_version`).
   - Quarter-mark integer arithmetic (`+4` correct/dropped, `-1` wrong, `0` blank) avoids IEEE-754 floating-point drift on `-0.25` penalties.

3. **Statistical Normalisation & Zero-SD Handling**:
   - Normalisation uses population standard deviation ($\sigma = \sqrt{\frac{1}{N}\sum(x_i - \mu)^2}$) so single-candidate or small test shifts remain well-defined:
     $$\text{normalised} = \text{round}_2\!\left(\frac{\text{raw} - \mu_{\text{shift}}}{\sigma_{\text{shift}}} \cdot \sigma_{\text{overall}} + \mu_{\text{overall}}\right)$$
   - When $\sigma_{\text{shift}} = 0$ (e.g., 1 candidate or uniform shift raw marks), $\frac{\text{raw} - \mu_{\text{shift}}}{\sigma_{\text{shift}}}$ is defined as `0`, mapping the candidate(s) to $\text{round}_2(\mu_{\text{overall}})$ and recording `zeroStdDevFallback = true`.
   - Ties break deterministically by `(normalisedMarks DESC, wrongCount ASC, candidateDob ASC, applicationId ASC, rollNumber ASC)`.

4. **Cross-Shift Completeness Gate (Invariant 6)**:
   - `runNormalisation` rejects (`409 Conflict`) if any sheet in `scope` is still `UPLOADED` / `CORRUPT`, if any active shift lacks a key or unscored sheet for its latest key version, or if shifts mix `PROVISIONAL` and `REVISED` stages.

5. **Admin Preview vs. Candidate Release Gate (Invariant 6 & 10)**:
   - Unpublished scoring previews (`/api/v1/evaluation/admin/merit-preview`, `/api/v1/evaluation/admin/sheets/:rollNumber/score-diff`) require `X-Admin-Role: CONTROLLER` (`403` otherwise).
   - `result-service` projects completed runs from `evaluation.scoring.completed` via authenticated HTTP export (`/internal/evaluation/normalisation-runs/:runId/export`) into `result_db` as `STAGED` (never auto-published).
   - `POST /api/v1/results/publications/publish` rejects `PROVISIONAL` runs (`409`) and gates candidate access (`/api/v1/results/by-roll/:rollNumber`) behind `status === 'PUBLISHED'`, `publishAt <= clock.now()`, and `X-Candidate-Id` ownership (`403`).

## Alternatives Considered

- **Sample standard deviation ($N - 1$)**: Undefined for shifts with $N = 1$ candidate (`division by zero`); population SD ($N$) converges identically at exam scale ($10^5$ per shift) while remaining clean for minimal cohorts.
- **Overwriting `sheet_scores` on revision**: Simpler table size, but destroys historical v1 raw marks needed for candidate helpdesk `"why did my marks change?"` diffs and auditability (Invariant 5 & Scenario 10). Keeping versioned rows satisfies both cleanly.

## Consequences

- Full lineage from PNG object -> OMR extraction -> key version -> raw breakdown -> normalisation version -> merit rank -> published candidate explanation diff is queryable and crash-resilient.
