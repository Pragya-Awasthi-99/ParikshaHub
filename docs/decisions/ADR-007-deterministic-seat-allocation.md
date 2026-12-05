# ADR-007: Deterministic Seat Allocation Algorithm and Capacity Protection

## Status
Accepted (Implemented & Verified in Scenario 2)

## Context
Up to 900,000 applicants submit 3 district preferences alongside ground-floor and scribe accessibility requirements across 450 centres and 3 shifts. Allocation must never overfill any centre-shift, must honor accessibility needs, must allocate fairly by district preference then application timestamp, and must produce identical results on repeated runs over the same inputs.

## Decision
1. **Deterministic Ordering**:
   - Applicants are sorted by `(submittedAt ASC, applicationId ASC)` (UUID lexicographic order breaks identical timestamps deterministically).
   - Active centre-shifts within each district are sorted by `(centreCode ASC, shiftCode ASC)`.
2. **Multi-Round Preference Passes with Capability Preservation**:
   - Allocation runs in 3 passes (`districtPref1` -> `districtPref2` -> `districtPref3`).
   - Within each district, monotonic cursors maintain amortized $O(1)$ lookup per applicant ($O(N \log N + M \log M)$ total time, $O(N + M)$ space).
   - General applicants fill non-ground-floor/non-scribe capacity first before touching ground-floor or scribe-capable seats, preventing general applicants from exhausting accessible seats needed by later applicants in the same pass.
3. **Database-Level Invariants & Concurrency**:
   - `centre_shifts` enforces PostgreSQL `CHECK` constraints (`0 <= allocated_count <= total_seats`, `0 <= allocated_ground_floor <= ground_floor_seats`, `0 <= allocated_scribe <= scribe_seats`).
   - `seat_allocations` enforces `UNIQUE (application_id)` (1 seat per applicant) and `UNIQUE (centre_shift_id, seat_number)`.
   - `examination-worker` serializes allocation runs via PostgreSQL `pg_advisory_xact_lock(20260201)` and bulk-persists seats using `unnest(...)`.
4. **Explicit Insufficient/Incompatible Capacity Handling**:
   - Applicants who cannot be placed in any of their 3 preferred districts without violating capacity or accessibility constraints are marked `UNALLOCATED` with a specific reason (`INSUFFICIENT_GROUND_FLOOR_SEATS`, `INSUFFICIENT_SCRIBE_SEATS`, `INSUFFICIENT_SEAT_CAPACITY`, etc.) rather than overfilling or dropping accessibility guarantees.

## Alternatives Considered
1. **Single-pass greedy allocation (`pref1/2/3` inline per applicant)**: Causes earlier applicants falling back to `pref2` to displace later applicants whose `pref1` was that district.
2. **Arbitrary 10% seat reservation buffer**: Rejected in favor of explicit capacity tracking and validation (`GET /api/v1/examination/capacity`).

## Trade-offs & Limitations
- Deterministic rebuild (`DELETE` + `unnest` `INSERT` inside a single advisory-locked ACID transaction) guarantees exact repeatability on identical inputs, assuming allocation runs execute prior to admit card issuance (Scenario 3 cancellation reallocation will handle incremental minimal-disruption moves without disturbing unaffected seats).
