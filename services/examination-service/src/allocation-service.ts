import { randomUUID } from 'node:crypto';
import {
  type ApplicationPaymentConfirmedPayload,
  type CentreCancelledPayload,
  type Clock,
  createEventEnvelope,
  EVENT_TYPES,
  type Logger,
  PRIORITY_LEVELS,
} from '@parikshahub/shared';
import type { Prisma, PrismaClient } from '../node_modules/.prisma-client';
import { allocateSeatsDeterministically, type AllocatorApplicant, type AllocatorShift } from './allocator';

export class ExamDomainError extends Error {
  constructor(
    public readonly statusCode: number,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export interface CreateCentreInput {
  code: string;
  name: string;
  districtCode: string;
  shifts: Array<{
    shiftCode: 'SHIFT_1' | 'SHIFT_2' | 'SHIFT_3';
    startsAt: string;
    totalSeats: number;
    groundFloorSeats: number;
    scribeSeats: number;
  }>;
}

export interface BulkApplicantSeedItem {
  applicationId: string;
  applicationNumber: string;
  candidateId: string;
  districtPref1: string;
  districtPref2: string;
  districtPref3: string;
  requiresGroundFloor: boolean;
  requiresScribe: boolean;
  submittedAt: string;
  confirmedAt: string;
}

export class ExaminationAllocationService {
  constructor(
    private readonly prisma: PrismaClient,
    private readonly clock: Clock,
    private readonly logger: Logger,
  ) {}

  async createCentre(input: CreateCentreInput) {
    for (const s of input.shifts) {
      if (s.totalSeats < 0 || s.groundFloorSeats < 0 || s.scribeSeats < 0) {
        throw new ExamDomainError(400, 'Seat capacities cannot be negative');
      }
      if (s.groundFloorSeats > s.totalSeats) {
        throw new ExamDomainError(400, 'groundFloorSeats cannot exceed totalSeats');
      }
      if (s.scribeSeats > s.totalSeats) {
        throw new ExamDomainError(400, 'scribeSeats cannot exceed totalSeats');
      }
    }

    try {
      return await this.prisma.examCentre.create({
        data: {
          code: input.code.trim().toUpperCase(),
          name: input.name.trim(),
          districtCode: input.districtCode.trim().toUpperCase(),
          shifts: {
            create: input.shifts.map((s) => ({
              shiftCode: s.shiftCode,
              startsAt: new Date(s.startsAt),
              totalSeats: s.totalSeats,
              groundFloorSeats: s.groundFloorSeats,
              scribeSeats: s.scribeSeats,
            })),
          },
        },
        include: { shifts: true },
      });
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === 'P2002') {
        throw new ExamDomainError(409, `Centre code ${input.code} already exists`);
      }
      throw err;
    }
  }

  async listCentres() {
    const centres = await this.prisma.examCentre.findMany({
      orderBy: { code: 'asc' },
      include: {
        shifts: {
          orderBy: { shiftCode: 'asc' },
        },
      },
    });
    return centres.map((c) => ({
      ...c,
      status: c.active ? ('ACTIVE' as const) : ('CANCELLED' as const),
    }));
  }

  async getCapacitySummary(districtCodes?: string[]) {
    const cleanDistricts = districtCodes?.map((d) => d.trim().toUpperCase()).filter(Boolean);
    const [shifts, eligibleCounts] = await Promise.all([
      this.prisma.centreShift.findMany({
        where: cleanDistricts?.length ? { centre: { districtCode: { in: cleanDistricts } } } : undefined,
        include: { centre: true },
      }),
      this.prisma.eligibleApplicant.findMany({
        where: cleanDistricts?.length ? { districtPref1: { in: cleanDistricts } } : undefined,
        select: {
          districtPref1: true,
          requiresGroundFloor: true,
          requiresScribe: true,
          eligibilityStatus: true,
        },
      }),
    ]);

    const byDistrict = new Map<
      string,
      {
        districtCode: string;
        totalSeats: number;
        groundFloorSeats: number;
        scribeSeats: number;
        allocatedCount: number;
        pref1Demand: number;
        pref1GroundFloorDemand: number;
        pref1ScribeDemand: number;
      }
    >();

    const ensureDistrict = (code: string) => {
      let row = byDistrict.get(code);
      if (!row) {
        row = {
          districtCode: code,
          totalSeats: 0,
          groundFloorSeats: 0,
          scribeSeats: 0,
          allocatedCount: 0,
          pref1Demand: 0,
          pref1GroundFloorDemand: 0,
          pref1ScribeDemand: 0,
        };
        byDistrict.set(code, row);
      }
      return row;
    };

    for (const s of shifts) {
      if (!s.centre.active) continue;
      const d = ensureDistrict(s.centre.districtCode);
      d.totalSeats += s.totalSeats;
      d.groundFloorSeats += s.groundFloorSeats;
      d.scribeSeats += s.scribeSeats;
      d.allocatedCount += s.allocatedCount;
    }

    for (const a of eligibleCounts) {
      const d = ensureDistrict(a.districtPref1);
      d.pref1Demand += 1;
      if (a.requiresGroundFloor) d.pref1GroundFloorDemand += 1;
      if (a.requiresScribe) d.pref1ScribeDemand += 1;
    }

    const districts = Array.from(byDistrict.values()).sort((a, b) =>
      a.districtCode.localeCompare(b.districtCode),
    );
    const totals = districts.reduce(
      (acc, d) => ({
        totalSeats: acc.totalSeats + d.totalSeats,
        groundFloorSeats: acc.groundFloorSeats + d.groundFloorSeats,
        scribeSeats: acc.scribeSeats + d.scribeSeats,
        allocatedCount: acc.allocatedCount + d.allocatedCount,
        eligibleApplicants: acc.eligibleApplicants + d.pref1Demand,
        groundFloorDemand: acc.groundFloorDemand + d.pref1GroundFloorDemand,
        scribeDemand: acc.scribeDemand + d.pref1ScribeDemand,
      }),
      {
        totalSeats: 0,
        groundFloorSeats: 0,
        scribeSeats: 0,
        allocatedCount: 0,
        eligibleApplicants: 0,
        groundFloorDemand: 0,
        scribeDemand: 0,
      },
    );

    return {
      totals,
      sufficientGlobalCapacity:
        totals.totalSeats >= totals.eligibleApplicants &&
        totals.groundFloorSeats >= totals.groundFloorDemand &&
        totals.scribeSeats >= totals.scribeDemand,
      districts,
    };
  }

  async upsertEligibleApplicantFromPaymentEvent(
    tx: Prisma.TransactionClient,
    payload: ApplicationPaymentConfirmedPayload,
  ) {
    await tx.eligibleApplicant.upsert({
      where: { applicationId: payload.applicationId },
      update: {
        fullName: payload.fullName ?? undefined,
        dob: payload.dob ?? undefined,
        photoKey: payload.photoKey ?? undefined,
        districtPref1: payload.districtPrefs[0].trim().toUpperCase(),
        districtPref2: payload.districtPrefs[1].trim().toUpperCase(),
        districtPref3: payload.districtPrefs[2].trim().toUpperCase(),
        requiresGroundFloor: payload.requiresGroundFloor,
        requiresScribe: payload.requiresScribe,
        submittedAt: new Date(payload.submittedAt),
        confirmedAt: new Date(payload.confirmedAt),
      },
      create: {
        applicationId: payload.applicationId,
        applicationNumber: payload.applicationNumber,
        candidateId: payload.candidateId,
        fullName: payload.fullName ?? null,
        dob: payload.dob ?? null,
        photoKey: payload.photoKey ?? null,
        districtPref1: payload.districtPrefs[0].trim().toUpperCase(),
        districtPref2: payload.districtPrefs[1].trim().toUpperCase(),
        districtPref3: payload.districtPrefs[2].trim().toUpperCase(),
        requiresGroundFloor: payload.requiresGroundFloor,
        requiresScribe: payload.requiresScribe,
        submittedAt: new Date(payload.submittedAt),
        confirmedAt: new Date(payload.confirmedAt),
        eligibilityStatus: 'ELIGIBLE',
      },
    });
  }

  async updateCandidatePhotoKey(
    tx: Prisma.TransactionClient,
    candidateId: string,
    photoKey: string,
  ) {
    await tx.eligibleApplicant.updateMany({
      where: { candidateId },
      data: { photoKey },
    });
  }

  async seedEligibleApplicantsBulk(items: BulkApplicantSeedItem[]): Promise<{ inserted: number }> {
    const chunkSize = 10_000;
    let totalInserted = 0;

    for (let i = 0; i < items.length; i += chunkSize) {
      const slice = items.slice(i, i + chunkSize);
      const appIds: string[] = [];
      const appNums: string[] = [];
      const candIds: string[] = [];
      const p1s: string[] = [];
      const p2s: string[] = [];
      const p3s: string[] = [];
      const gfs: boolean[] = [];
      const scribes: boolean[] = [];
      const subs: Date[] = [];
      const confs: Date[] = [];

      for (const item of slice) {
        appIds.push(item.applicationId);
        appNums.push(item.applicationNumber);
        candIds.push(item.candidateId);
        p1s.push(item.districtPref1.toUpperCase());
        p2s.push(item.districtPref2.toUpperCase());
        p3s.push(item.districtPref3.toUpperCase());
        gfs.push(item.requiresGroundFloor);
        scribes.push(item.requiresScribe);
        subs.push(new Date(item.submittedAt));
        confs.push(new Date(item.confirmedAt));
      }

      const affected = await this.prisma.$executeRaw`
        INSERT INTO eligible_applicants (
          application_id, application_number, candidate_id,
          district_pref_1, district_pref_2, district_pref_3,
          requires_ground_floor, requires_scribe,
          submitted_at, confirmed_at, eligibility_status,
          created_at, updated_at
        )
        SELECT
          u.app_id, u.app_num, u.cand_id,
          u.p1, u.p2, u.p3,
          u.gf, u.sc,
          u.sub_at, u.conf_at, 'ELIGIBLE',
          NOW(), NOW()
        FROM unnest(
          ${appIds}::uuid[],
          ${appNums}::text[],
          ${candIds}::uuid[],
          ${p1s}::text[],
          ${p2s}::text[],
          ${p3s}::text[],
          ${gfs}::boolean[],
          ${scribes}::boolean[],
          ${subs}::timestamptz[],
          ${confs}::timestamptz[]
        ) AS u(app_id, app_num, cand_id, p1, p2, p3, gf, sc, sub_at, conf_at)
        ON CONFLICT (application_id) DO NOTHING
      `;
      totalInserted += Number(affected);
    }

    return { inserted: totalInserted };
  }

  async requestAllocationRun(
    correlationId: string,
    incremental = false,
    cohort?: { districtCodes?: string[]; applicationIds?: string[] },
  ) {
    const now = await this.clock.now();
    const cleanDistricts = cohort?.districtCodes?.map((d) => d.trim().toUpperCase()).filter(Boolean);
    const cleanAppIds = cohort?.applicationIds?.filter(Boolean);

    return this.prisma.$transaction(async (tx) => {
      const run = await tx.allocationRun.create({
        data: {
          status: 'QUEUED',
        },
      });

      const envelope = createEventEnvelope({
        eventType: EVENT_TYPES.ALLOCATION_RUN_REQUESTED,
        schemaVersion: 1,
        correlationId,
        occurredAt: now,
        producer: 'examination-service',
        aggregateId: run.id,
        payload: {
          allocationRunId: run.id,
          incremental,
          ...(cleanDistricts?.length ? { districtCodes: cleanDistricts } : {}),
          ...(cleanAppIds?.length ? { applicationIds: cleanAppIds } : {}),
        },
      });

      await tx.outboxEvent.create({
        data: {
          id: envelope.eventId,
          aggregateId: run.id,
          eventType: envelope.eventType,
          schemaVersion: envelope.schemaVersion,
          routingKey: EVENT_TYPES.ALLOCATION_RUN_REQUESTED,
          payload: envelope as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        },
      });

      return run;
    });
  }

  async executeAllocationRun(
    allocationRunId: string,
    correlationId: string,
    incremental = false,
    cohort?: { districtCodes?: string[]; applicationIds?: string[] },
  ) {
    const startedAt = await this.clock.now();
    const cleanDistricts = cohort?.districtCodes?.map((d) => d.trim().toUpperCase()).filter(Boolean);
    const cleanAppIds = cohort?.applicationIds?.filter(Boolean);
    const hasCohortFilter = Boolean(cleanDistricts?.length || cleanAppIds?.length);

    await this.prisma.allocationRun.update({
      where: { id: allocationRunId },
      data: { status: 'RUNNING', startedAt },
    });

    try {
      const result = await this.prisma.$transaction(
        async (tx) => {
          // Serialize allocation runs across worker replicas using PostgreSQL transaction advisory lock
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(20260201)`;

          const rawShifts = await tx.centreShift.findMany({
            where: {
              centre: {
                active: true,
                ...(cleanDistricts?.length ? { districtCode: { in: cleanDistricts } } : {}),
              },
            },
            include: { centre: true },
          });

          if (!incremental) {
            const rawApplicants = await tx.eligibleApplicant.findMany({
              where: cleanAppIds?.length
                ? { applicationId: { in: cleanAppIds } }
                : cleanDistricts?.length
                  ? { districtPref1: { in: cleanDistricts } }
                  : undefined,
              orderBy: [{ submittedAt: 'asc' }, { applicationId: 'asc' }],
            });

            const engineShifts: AllocatorShift[] = rawShifts.map((s) => ({
              centreShiftId: s.id,
              centreCode: s.centre.code,
              districtCode: s.centre.districtCode,
              shiftCode: s.shiftCode,
              totalSeats: s.totalSeats,
              groundFloorSeats: s.groundFloorSeats,
              scribeSeats: s.scribeSeats,
            }));

            const engineApplicants: AllocatorApplicant[] = rawApplicants.map((a) => ({
              applicationId: a.applicationId,
              applicationNumber: a.applicationNumber,
              candidateId: a.candidateId,
              districtPref1: a.districtPref1,
              districtPref2: a.districtPref2,
              districtPref3: a.districtPref3,
              requiresGroundFloor: a.requiresGroundFloor,
              requiresScribe: a.requiresScribe,
              submittedAtMs: a.submittedAt.getTime(),
            }));

            const computed = allocateSeatsDeterministically(engineApplicants, engineShifts);

            if (hasCohortFilter) {
              // Scoped cohort rebuild: clear only allocations for this cohort without touching manual records
              const targetAppIds = rawApplicants.map((a) => a.applicationId);
              if (targetAppIds.length > 0) {
                await tx.$executeRaw`
                  DELETE FROM seat_allocations WHERE application_id = ANY(${targetAppIds}::uuid[])
                `;
              }
              const scopedShiftIds = rawShifts.map((s) => s.id);
              if (scopedShiftIds.length > 0) {
                await tx.$executeRaw`
                  UPDATE centre_shifts
                  SET allocated_count = 0, allocated_ground_floor = 0, allocated_scribe = 0, updated_at = NOW()
                  WHERE id = ANY(${scopedShiftIds}::uuid[])
                `;
              }
            } else {
              // Rebuild seat_allocations & reset shift counters atomically for deterministic idempotent re-runs
              await tx.$executeRaw`DELETE FROM seat_allocations`;
              await tx.$executeRaw`
                UPDATE centre_shifts
                SET allocated_count = 0, allocated_ground_floor = 0, allocated_scribe = 0, updated_at = NOW()
              `;
            }

            if (computed.shiftUsage.length > 0) {
              const sIds = computed.shiftUsage.map((u) => u.centreShiftId);
              const sTotal = computed.shiftUsage.map((u) => u.allocatedCount);
              const sGf = computed.shiftUsage.map((u) => u.allocatedGroundFloor);
              const sScribe = computed.shiftUsage.map((u) => u.allocatedScribe);

              await tx.$executeRaw`
                UPDATE centre_shifts AS cs
                SET
                  allocated_count = u.tot,
                  allocated_ground_floor = u.gf,
                  allocated_scribe = u.sc,
                  updated_at = NOW()
                FROM unnest(${sIds}::uuid[], ${sTotal}::int[], ${sGf}::int[], ${sScribe}::int[])
                  AS u(id, tot, gf, sc)
                WHERE cs.id = u.id
              `;
            }

            const chunkSize = 20_000;
            const completedAt = await this.clock.now();
            for (let i = 0; i < computed.allocations.length; i += chunkSize) {
              const chunk = computed.allocations.slice(i, i + chunkSize);
              const ids = chunk.map(() => randomUUID());
              const runIds = chunk.map(() => allocationRunId);
              const appIds = chunk.map((a) => a.applicationId);
              const candIds = chunk.map((a) => a.candidateId);
              const shiftIds = chunk.map((a) => a.centreShiftId);
              const seatNums = chunk.map((a) => a.seatNumber);
              const prefs = chunk.map((a) => a.matchedPreference);
              const rolls = chunk.map((a) => a.rollNumber);

              await tx.$executeRaw`
                INSERT INTO seat_allocations (
                  id, allocation_run_id, application_id, candidate_id,
                  centre_shift_id, seat_number, matched_preference, roll_number, status, allocated_at
                )
                SELECT
                  u.id, u.run_id, u.app_id, u.cand_id,
                  u.shift_id, u.seat_num, u.pref, u.roll, 'ACTIVE', ${completedAt}
                FROM unnest(
                  ${ids}::uuid[],
                  ${runIds}::uuid[],
                  ${appIds}::uuid[],
                  ${candIds}::uuid[],
                  ${shiftIds}::uuid[],
                  ${seatNums}::int[],
                  ${prefs}::int[],
                  ${rolls}::text[]
                ) AS u(id, run_id, app_id, cand_id, shift_id, seat_num, pref, roll)
              `;
            }

            if (computed.allocations.length > 0) {
              for (let i = 0; i < computed.allocations.length; i += chunkSize) {
                const appIds = computed.allocations.slice(i, i + chunkSize).map((a) => a.applicationId);
                await tx.$executeRaw`
                  UPDATE eligible_applicants
                  SET eligibility_status = 'ALLOCATED', unallocated_reason = NULL, updated_at = NOW()
                  WHERE application_id = ANY(${appIds}::uuid[])
                `;
              }
            }

            if (computed.unallocated.length > 0) {
              for (let i = 0; i < computed.unallocated.length; i += chunkSize) {
                const slice = computed.unallocated.slice(i, i + chunkSize);
                const uAppIds = slice.map((u) => u.applicationId);
                const uReasons = slice.map((u) => u.reason);
                await tx.$executeRaw`
                  UPDATE eligible_applicants AS ea
                  SET eligibility_status = 'UNALLOCATED', unallocated_reason = u.reason, updated_at = NOW()
                  FROM unnest(${uAppIds}::uuid[], ${uReasons}::text[]) AS u(app_id, reason)
                  WHERE ea.application_id = u.app_id
                `;
              }
            }

            const updatedRun = await tx.allocationRun.update({
              where: { id: allocationRunId },
              data: {
                status: 'COMPLETED',
                totalApplicants: rawApplicants.length,
                allocatedCount: computed.allocations.length,
                unallocatedCount: computed.unallocated.length,
                deterministicHash: computed.deterministicHash,
                durationMs: computed.durationMs,
                completedAt,
              },
            });

            const outEnvelope = createEventEnvelope({
              eventType: EVENT_TYPES.SEAT_ALLOCATED,
              schemaVersion: 1,
              correlationId,
              occurredAt: completedAt,
              producer: 'examination-service',
              aggregateId: allocationRunId,
              payload: {
                allocationRunId,
                totalApplicants: rawApplicants.length,
                allocatedCount: computed.allocations.length,
                unallocatedCount: computed.unallocated.length,
                deterministicHash: computed.deterministicHash,
              },
            });

            await tx.outboxEvent.create({
              data: {
                id: outEnvelope.eventId,
                aggregateId: allocationRunId,
                eventType: outEnvelope.eventType,
                schemaVersion: outEnvelope.schemaVersion,
                routingKey: EVENT_TYPES.SEAT_ALLOCATED,
                payload: outEnvelope as unknown as Prisma.InputJsonValue,
                status: 'PENDING',
              },
            });

            return updatedRun;
          }

          // Incremental mode: allocate only pending ELIGIBLE applicants into remaining shift seats
          const pendingApplicants = await tx.eligibleApplicant.findMany({
            where: { eligibilityStatus: 'ELIGIBLE' },
            orderBy: [{ submittedAt: 'asc' }, { applicationId: 'asc' }],
          });

          const shiftOffsets = new Map<
            string,
            { baseCount: number; baseGf: number; baseScribe: number }
          >();
          const remainingShifts: AllocatorShift[] = rawShifts.map((s) => {
            shiftOffsets.set(s.id, {
              baseCount: s.allocatedCount,
              baseGf: s.allocatedGroundFloor,
              baseScribe: s.allocatedScribe,
            });
            return {
              centreShiftId: s.id,
              centreCode: s.centre.code,
              districtCode: s.centre.districtCode,
              shiftCode: s.shiftCode,
              totalSeats: Math.max(0, s.totalSeats - s.allocatedCount),
              groundFloorSeats: Math.max(0, s.groundFloorSeats - s.allocatedGroundFloor),
              scribeSeats: Math.max(0, s.scribeSeats - s.allocatedScribe),
            };
          });

          const engineApplicants: AllocatorApplicant[] = pendingApplicants.map((a) => ({
            applicationId: a.applicationId,
            applicationNumber: a.applicationNumber,
            candidateId: a.candidateId,
            districtPref1: a.districtPref1,
            districtPref2: a.districtPref2,
            districtPref3: a.districtPref3,
            requiresGroundFloor: a.requiresGroundFloor,
            requiresScribe: a.requiresScribe,
            submittedAtMs: a.submittedAt.getTime(),
          }));

          const computed = allocateSeatsDeterministically(engineApplicants, remainingShifts);
          const completedAt = await this.clock.now();

          for (const usage of computed.shiftUsage) {
            if (usage.allocatedCount === 0) continue;
            await tx.centreShift.update({
              where: { id: usage.centreShiftId },
              data: {
                allocatedCount: { increment: usage.allocatedCount },
                allocatedGroundFloor: { increment: usage.allocatedGroundFloor },
                allocatedScribe: { increment: usage.allocatedScribe },
              },
            });
          }

          const shiftMeta = new Map(rawShifts.map((s) => [s.id, s]));
          for (const a of computed.allocations) {
            const base = shiftOffsets.get(a.centreShiftId)!;
            const meta = shiftMeta.get(a.centreShiftId)!;
            const realSeatNum = base.baseCount + a.seatNumber;
            const shiftDigits = meta.shiftCode.replace(/\D/g, '') || '1';
            const realRoll = `PH26-${meta.centre.code}-S${shiftDigits}-${String(realSeatNum).padStart(4, '0')}`;

            await tx.seatAllocation.create({
              data: {
                allocationRunId,
                applicationId: a.applicationId,
                candidateId: a.candidateId,
                centreShiftId: a.centreShiftId,
                seatNumber: realSeatNum,
                matchedPreference: a.matchedPreference,
                rollNumber: realRoll,
                status: 'ACTIVE',
                allocatedAt: completedAt,
              },
            });
            await tx.eligibleApplicant.update({
              where: { applicationId: a.applicationId },
              data: { eligibilityStatus: 'ALLOCATED', unallocatedReason: null },
            });
          }

          for (const u of computed.unallocated) {
            await tx.eligibleApplicant.update({
              where: { applicationId: u.applicationId },
              data: { eligibilityStatus: 'UNALLOCATED', unallocatedReason: u.reason },
            });
          }

          return tx.allocationRun.update({
            where: { id: allocationRunId },
            data: {
              status: 'COMPLETED',
              totalApplicants: pendingApplicants.length,
              allocatedCount: computed.allocations.length,
              unallocatedCount: computed.unallocated.length,
              deterministicHash: computed.deterministicHash,
              durationMs: computed.durationMs,
              completedAt,
            },
          });
        },
        { timeout: 120_000 },
      );

      this.logger.info(
        {
          allocationRunId,
          allocatedCount: result.allocatedCount,
          unallocatedCount: result.unallocatedCount,
          deterministicHash: result.deterministicHash,
          durationMs: result.durationMs,
        },
        'Deterministic seat allocation run completed',
      );
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      await this.prisma.allocationRun.update({
        where: { id: allocationRunId },
        data: { status: 'FAILED', errorMessage: msg.slice(0, 500) },
      });
      throw err;
    }
  }

  async listAllocationRuns() {
    return this.prisma.allocationRun.findMany({
      orderBy: { createdAt: 'desc' },
      take: 20,
    });
  }

  async getAllocationRun(runId: string) {
    const run = await this.prisma.allocationRun.findUnique({ where: { id: runId } });
    if (!run) throw new ExamDomainError(404, 'AllocationRun not found');
    return run;
  }

  private async buildAllocationWhere(
    centreCode?: string,
    search?: string,
    shiftCode?: string,
    status?: string,
  ): Promise<Prisma.SeatAllocationWhereInput> {
    const cleanSearch = search?.trim();
    const numericSeat = cleanSearch && /^\d+$/.test(cleanSearch) ? Number(cleanSearch) : null;
    let matchingAppIds: string[] = [];
    if (cleanSearch) {
      const matchedApplicants = await this.prisma.eligibleApplicant.findMany({
        where: {
          OR: [
            { applicationNumber: { contains: cleanSearch, mode: 'insensitive' } },
            { fullName: { contains: cleanSearch, mode: 'insensitive' } },
          ],
        },
        select: { applicationId: true },
        take: 1000,
      });
      matchingAppIds = matchedApplicants.map((a) => a.applicationId);
    }

    return {
      ...(status ? { status } : {}),
      ...(centreCode || shiftCode
        ? {
            centreShift: {
              ...(centreCode ? { centre: { code: centreCode } } : {}),
              ...(shiftCode ? { shiftCode } : {}),
            },
          }
        : {}),
      ...(cleanSearch
        ? {
            OR: [
              { rollNumber: { contains: cleanSearch, mode: 'insensitive' } },
              { centreShift: { centre: { code: { contains: cleanSearch, mode: 'insensitive' } } } },
              ...(matchingAppIds.length > 0 ? [{ applicationId: { in: matchingAppIds } }] : []),
              ...(numericSeat !== null ? [{ seatNumber: numericSeat }] : []),
            ],
          }
        : {}),
    };
  }

  async listAllocations(
    limit = 100,
    centreCode?: string,
    search?: string,
    page = 1,
    shiftCode?: string,
    status?: string,
  ) {
    const take = Math.min(Math.max(limit, 1), 500);
    const skip = (Math.max(page, 1) - 1) * take;
    const where = await this.buildAllocationWhere(centreCode, search, shiftCode, status);
    const rows = await this.prisma.seatAllocation.findMany({
      where,
      skip,
      take,
      orderBy: { rollNumber: 'asc' },
      include: {
        centreShift: {
          include: { centre: true },
        },
      },
    });
    const appIds = rows.map((r) => r.applicationId);
    const [applicants, admitCards] =
      appIds.length > 0
        ? await Promise.all([
            this.prisma.eligibleApplicant.findMany({
              where: { applicationId: { in: appIds } },
              select: {
                applicationId: true,
                applicationNumber: true,
                fullName: true,
                requiresGroundFloor: true,
                requiresScribe: true,
              },
            }),
            this.prisma.admitCard.findMany({
              where: { applicationId: { in: appIds } },
              orderBy: { cardVersion: 'desc' },
              select: {
                applicationId: true,
                status: true,
                cardVersion: true,
                qrToken: true,
              },
            }),
          ])
        : [[], []];
    const applicantMap = new Map(applicants.map((a) => [a.applicationId, a]));
    const latestCardMap = new Map<string, (typeof admitCards)[number]>();
    for (const c of admitCards) {
      if (!latestCardMap.has(c.applicationId)) {
        latestCardMap.set(c.applicationId, c);
      }
    }

    return rows.map((r) => {
      const app = applicantMap.get(r.applicationId);
      const card = latestCardMap.get(r.applicationId);
      const reqGf = app?.requiresGroundFloor ?? false;
      const reqScribe = app?.requiresScribe ?? false;
      const allocatedGroundFloor = reqGf && r.centreShift.groundFloorSeats > 0;
      const allocatedScribe = reqScribe && r.centreShift.scribeSeats > 0;
      return {
        ...r,
        applicationNumber: app?.applicationNumber ?? null,
        fullName: app?.fullName ?? null,
        admitCardStatus: card?.status ?? 'NOT_GENERATED',
        admitCardVersion: card?.cardVersion ?? null,
        admitCardQrToken: card?.qrToken ?? null,
        requiresGroundFloor: reqGf,
        requiresScribe: reqScribe,
        allocatedGroundFloor,
        allocatedScribe,
      };
    });
  }

  async countAllocations(centreCode?: string, search?: string, shiftCode?: string, status?: string) {
    const where = await this.buildAllocationWhere(centreCode, search, shiftCode, status);
    return this.prisma.seatAllocation.count({ where });
  }

  async getOverviewStats() {
    const [
      activeCentres,
      cancelledCentres,
      shifts,
      eligibleTotal,
      portalEligibleCount,
      portalAllocatedCount,
      portalUnallocatedCount,
      eligiblePending,
      allocatedCount,
      unallocatedCount,
      activeAllocationsCount,
      latestRun,
      admitIssuedActiveRows,
      admitQueuedPending,
      admitAwaitingQueueRows,
      admitFailedOrWithdrawn,
      latestBatch,
    ] = await Promise.all([
      this.prisma.examCentre.count({ where: { active: true } }),
      this.prisma.examCentre.count({ where: { active: false } }),
      this.prisma.centreShift.findMany({
        where: { centre: { active: true } },
        select: {
          totalSeats: true,
          groundFloorSeats: true,
          scribeSeats: true,
          allocatedCount: true,
        },
      }),
      this.prisma.eligibleApplicant.count(),
      this.prisma.eligibleApplicant.count({
        where: { applicationNumber: { startsWith: 'PH2026-' } },
      }),
      this.prisma.eligibleApplicant.count({
        where: { applicationNumber: { startsWith: 'PH2026-' }, eligibilityStatus: 'ALLOCATED' },
      }),
      this.prisma.eligibleApplicant.count({
        where: { applicationNumber: { startsWith: 'PH2026-' }, eligibilityStatus: 'UNALLOCATED' },
      }),
      this.prisma.eligibleApplicant.count({ where: { eligibilityStatus: 'ELIGIBLE' } }),
      this.prisma.eligibleApplicant.count({ where: { eligibilityStatus: 'ALLOCATED' } }),
      this.prisma.eligibleApplicant.count({ where: { eligibilityStatus: 'UNALLOCATED' } }),
      this.prisma.seatAllocation.count({ where: { status: 'ACTIVE' } }),
      this.prisma.allocationRun.findFirst({ orderBy: { createdAt: 'desc' } }),
      this.prisma.$queryRaw<Array<{ cnt: bigint }>>`
        SELECT COUNT(*)::bigint AS cnt
        FROM admit_cards ac
        JOIN seat_allocations sa ON sa.application_id = ac.application_id
        WHERE ac.status = 'ISSUED' AND sa.status = 'ACTIVE'
      `,
      this.prisma.admitCard.count({ where: { status: 'PENDING' } }),
      this.prisma.$queryRaw<Array<{ cnt: bigint }>>`
        SELECT COUNT(*)::bigint AS cnt
        FROM seat_allocations sa
        WHERE sa.status = 'ACTIVE'
          AND NOT EXISTS (
            SELECT 1 FROM admit_cards ac
            WHERE ac.application_id = sa.application_id
              AND ac.status IN ('ISSUED', 'PENDING')
          )
      `,
      this.prisma.admitCard.count({ where: { status: { in: ['FAILED', 'WITHDRAWN'] } } }),
      this.prisma.admitCardBatchRun.findFirst({ orderBy: { createdAt: 'desc' } }),
    ]);

    const admitCardsIssued = Number(admitIssuedActiveRows[0]?.cnt ?? 0n);
    const admitCardsAwaitingQueue = Number(admitAwaitingQueueRows[0]?.cnt ?? 0n);
    const admitCardsPending = admitQueuedPending + admitCardsAwaitingQueue;

    const capacity = shifts.reduce(
      (acc, s) => ({
        totalSeats: acc.totalSeats + s.totalSeats,
        groundFloorSeats: acc.groundFloorSeats + s.groundFloorSeats,
        scribeSeats: acc.scribeSeats + s.scribeSeats,
        occupiedSeats: acc.occupiedSeats + s.allocatedCount,
      }),
      { totalSeats: 0, groundFloorSeats: 0, scribeSeats: 0, occupiedSeats: 0 },
    );

    return {
      totalCentres: activeCentres,
      activeCentres,
      cancelledCentres,
      configuredCentresTotal: activeCentres + cancelledCentres,
      totalShifts: shifts.length,
      totalSeatCapacity: capacity.totalSeats,
      availableSeatCapacity: Math.max(capacity.totalSeats - capacity.occupiedSeats, 0),
      groundFloorCapacity: capacity.groundFloorSeats,
      scribeCapacity: capacity.scribeSeats,
      eligibleTotal,
      portalEligibleCount,
      portalAllocatedCount,
      portalUnallocatedCount,
      testSeededEligibleCount: Math.max(eligibleTotal - portalEligibleCount, 0),
      eligiblePending,
      allocatedCount: activeAllocationsCount,
      eligibleAllocatedCount: allocatedCount,
      unallocatedCount,
      admitCardsIssued,
      admitCardsQueuedPending: admitQueuedPending,
      admitCardsAwaitingQueue,
      admitCardsPending,
      admitCardsFailed: admitFailedOrWithdrawn,
      latestAllocationRun: latestRun,
      latestAdmitCardBatch: latestBatch,
    };
  }

  async resolveRollNumbers(rollNumbers: string[]) {
    const rows = await this.prisma.seatAllocation.findMany({
      where: { rollNumber: { in: rollNumbers } },
      include: {
        centreShift: {
          include: { centre: true },
        },
      },
    });
    const appIds = rows.map((r) => r.applicationId);
    const applicants =
      appIds.length > 0
        ? await this.prisma.eligibleApplicant.findMany({
            where: { applicationId: { in: appIds } },
            select: { applicationId: true, fullName: true, dob: true },
          })
        : [];
    const byAppId = new Map(applicants.map((a) => [a.applicationId, a]));

    return rows.map((r) => {
      const applicant = byAppId.get(r.applicationId);
      return {
        rollNumber: r.rollNumber,
        applicationId: r.applicationId,
        candidateId: r.candidateId,
        fullName: applicant?.fullName ?? null,
        dob: applicant?.dob ?? null,
        centreCode: r.centreShift.centre.code,
        districtCode: r.centreShift.centre.districtCode,
        shiftCode: r.centreShift.shiftCode,
        status: r.status,
      };
    });
  }

  async getAllocationByApplication(applicationId: string) {
    const applicant = await this.prisma.eligibleApplicant.findUnique({
      where: { applicationId },
    });
    if (!applicant) {
      throw new ExamDomainError(404, 'Eligible applicant not found for applicationId');
    }

    const allocation = await this.prisma.seatAllocation.findUnique({
      where: { applicationId },
      include: {
        centreShift: {
          include: { centre: true },
        },
      },
    });

    return {
      applicant,
      allocation,
    };
  }

  async listCancellationRuns() {
    return this.prisma.centreCancellationRun.findMany({
      orderBy: { createdAt: 'desc' },
      take: 30,
    });
  }

  /**
   * Cancels an active exam centre and reallocates ONLY candidates allocated to it
   * across remaining active centres/shifts without disturbing unaffected candidates.
   */
  async cancelCentreAndReallocate(
    params: { centreIdOrCode: string; reason: string; targetDistrictCodes?: string[] },
    correlationId: string,
  ) {
    const now = await this.clock.now();
    const cleanRef = params.centreIdOrCode.trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(cleanRef);
    const cleanDistricts = params.targetDistrictCodes
      ?.map((d) => d.trim().toUpperCase())
      .filter(Boolean);

    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(20260201)`;

        const centre = await tx.examCentre.findFirst({
          where: isUuid ? { id: cleanRef } : { code: cleanRef.toUpperCase() },
          include: { shifts: true },
        });
        if (!centre) {
          throw new ExamDomainError(404, `ExamCentre "${cleanRef}" not found`);
        }
        if (!centre.active) {
          throw new ExamDomainError(409, `ExamCentre ${centre.code} is already cancelled`);
        }

        await tx.examCentre.update({
          where: { id: centre.id },
          data: {
            active: false,
            cancelledAt: now,
            cancellationReason: params.reason.trim(),
          },
        });

        const affectedAllocations = await tx.seatAllocation.findMany({
          where: {
            status: 'ACTIVE',
            centreShift: { centreId: centre.id },
          },
          include: {
            centreShift: true,
          },
        });

        // Reset vacated shift occupancy on the cancelled centre
        if (centre.shifts.length > 0) {
          await tx.centreShift.updateMany({
            where: { centreId: centre.id },
            data: {
              allocatedCount: 0,
              allocatedGroundFloor: 0,
              allocatedScribe: 0,
            },
          });
        }

        const cancellationRunId = randomUUID();
        if (affectedAllocations.length === 0) {
          const runRecord = await tx.centreCancellationRun.create({
            data: {
              id: cancellationRunId,
              centreId: centre.id,
              centreCode: centre.code,
              reason: params.reason.trim(),
              affectedCount: 0,
              reallocatedCount: 0,
              unallocatedCount: 0,
              reissuedCardsCount: 0,
              completedAt: now,
            },
          });
          return {
            cancellationRun: runRecord,
            reallocatedCount: 0,
            unallocatedCount: 0,
            reissuedCardsCount: 0,
          };
        }

        const affectedAppIds = affectedAllocations.map((a) => a.applicationId);
        const affectedApplicants = await tx.eligibleApplicant.findMany({
          where: { applicationId: { in: affectedAppIds } },
          orderBy: [{ submittedAt: 'asc' }, { applicationId: 'asc' }],
        });

        const remainingShiftsRaw = await tx.centreShift.findMany({
          where: {
            centre: {
              active: true,
              id: { not: centre.id },
              ...(cleanDistricts?.length ? { districtCode: { in: cleanDistricts } } : {}),
            },
          },
          include: { centre: true },
        });

        const maxSeatRows =
          remainingShiftsRaw.length > 0
            ? await tx.$queryRaw<Array<{ centre_shift_id: string; max_seat: number | null }>>`
                SELECT centre_shift_id, MAX(seat_number)::int AS max_seat
                FROM seat_allocations
                WHERE centre_shift_id = ANY(${remainingShiftsRaw.map((s) => s.id)}::uuid[])
                GROUP BY centre_shift_id
              `
            : [];
        const maxSeatByShift = new Map(maxSeatRows.map((r) => [r.centre_shift_id, r.max_seat ?? 0]));

        const remainingEngineShifts: AllocatorShift[] = remainingShiftsRaw.map((s) => ({
          centreShiftId: s.id,
          centreCode: s.centre.code,
          districtCode: s.centre.districtCode,
          shiftCode: s.shiftCode,
          totalSeats: Math.max(0, s.totalSeats - s.allocatedCount),
          groundFloorSeats: Math.max(0, s.groundFloorSeats - s.allocatedGroundFloor),
          scribeSeats: Math.max(0, s.scribeSeats - s.allocatedScribe),
        }));

        const affectedEngineApplicants: AllocatorApplicant[] = affectedApplicants.map((a) => ({
          applicationId: a.applicationId,
          applicationNumber: a.applicationNumber,
          candidateId: a.candidateId,
          districtPref1: a.districtPref1,
          districtPref2: a.districtPref2,
          districtPref3: a.districtPref3,
          requiresGroundFloor: a.requiresGroundFloor,
          requiresScribe: a.requiresScribe,
          submittedAtMs: a.submittedAt.getTime(),
        }));

        const computed = allocateSeatsDeterministically(affectedEngineApplicants, remainingEngineShifts);
        const reallocRun = await tx.allocationRun.create({
          data: {
            status: 'COMPLETED',
            totalApplicants: affectedApplicants.length,
            allocatedCount: computed.allocations.length,
            unallocatedCount: computed.unallocated.length,
            deterministicHash: computed.deterministicHash,
            durationMs: computed.durationMs,
            startedAt: now,
            completedAt: now,
          },
        });

        const shiftMeta = new Map(remainingShiftsRaw.map((s) => [s.id, s]));
        const oldAllocByApp = new Map(affectedAllocations.map((a) => [a.applicationId, a]));

        for (const usage of computed.shiftUsage) {
          if (usage.allocatedCount === 0) continue;
          await tx.centreShift.update({
            where: { id: usage.centreShiftId },
            data: {
              allocatedCount: { increment: usage.allocatedCount },
              allocatedGroundFloor: { increment: usage.allocatedGroundFloor },
              allocatedScribe: { increment: usage.allocatedScribe },
            },
          });
        }

        // Invalidate ALL previous admit cards for affected candidates before creating new reissues
        const reallocatedAppIds = computed.allocations.map((a) => a.applicationId);
        const unallocatedAppIds = computed.unallocated.map((u) => u.applicationId);
        if (reallocatedAppIds.length > 0) {
          await tx.admitCard.updateMany({
            where: {
              applicationId: { in: reallocatedAppIds },
              status: { in: ['PENDING', 'ISSUED'] },
            },
            data: { status: 'REPLACED', updatedAt: now },
          });
        }
        if (unallocatedAppIds.length > 0) {
          await tx.admitCard.updateMany({
            where: {
              applicationId: { in: unallocatedAppIds },
              status: { in: ['PENDING', 'ISSUED'] },
            },
            data: { status: 'WITHDRAWN', updatedAt: now },
          });
        }

        const existingCardMaxRows = await tx.$queryRaw<
          Array<{ application_id: string; max_version: number | null }>
        >`
          SELECT application_id, MAX(card_version)::int AS max_version
          FROM admit_cards
          WHERE application_id = ANY(${affectedAppIds}::uuid[])
          GROUP BY application_id
        `;
        const maxVersionByApp = new Map(
          existingCardMaxRows.map((r) => [r.application_id, r.max_version ?? 0]),
        );

        const reissueBatchId = randomUUID();
        if (computed.allocations.length > 0) {
          await tx.admitCardBatchRun.create({
            data: {
              id: reissueBatchId,
              allocationRunId: reallocRun.id,
              batchType: 'CENTRE_REISSUE',
              status: 'PROCESSING',
              totalCards: computed.allocations.length,
              startedAt: now,
            },
          });
        }

        const notificationItems: CentreCancelledPayload['notifications'] = [];
        const admitCardsToCreate: Prisma.AdmitCardCreateManyInput[] = [];
        const outboxToCreate: Prisma.OutboxEventCreateManyInput[] = [];

        const reallocShiftIds: string[] = [];
        const reallocSeats: number[] = [];
        const reallocPrefs: number[] = [];
        const reallocRolls: string[] = [];
        const reallocAppIdList: string[] = [];

        for (const a of computed.allocations) {
          const meta = shiftMeta.get(a.centreShiftId)!;
          const prev = oldAllocByApp.get(a.applicationId)!;
          const realSeatNum = (maxSeatByShift.get(a.centreShiftId) ?? 0) + a.seatNumber;
          const shiftDigits = meta.shiftCode.replace(/\D/g, '') || '1';
          const realRoll = `PH26-${meta.centre.code}-S${shiftDigits}-${String(realSeatNum).padStart(4, '0')}`;

          reallocAppIdList.push(a.applicationId);
          reallocShiftIds.push(a.centreShiftId);
          reallocSeats.push(realSeatNum);
          reallocPrefs.push(a.matchedPreference);
          reallocRolls.push(realRoll);

          const hadCard = (maxVersionByApp.get(a.applicationId) ?? 0) > 0;
          const newCardVersion = (maxVersionByApp.get(a.applicationId) ?? 0) + 1;
          const cardId = randomUUID();
          admitCardsToCreate.push({
            id: cardId,
            batchRunId: reissueBatchId,
            applicationId: a.applicationId,
            candidateId: a.candidateId,
            rollNumber: realRoll,
            centreCode: meta.centre.code,
            shiftCode: meta.shiftCode,
            seatNumber: realSeatNum,
            cardVersion: newCardVersion,
            qrToken: randomUUID(),
            status: 'PENDING',
            priority: PRIORITY_LEVELS.URGENT,
          });

          const cardEnv = createEventEnvelope({
            eventType: EVENT_TYPES.ADMIT_CARD_REQUESTED,
            schemaVersion: 1,
            correlationId,
            occurredAt: now,
            producer: 'examination-service',
            aggregateId: cardId,
            payload: {
              admitCardId: cardId,
              batchRunId: reissueBatchId,
              applicationId: a.applicationId,
              cardVersion: newCardVersion,
              priority: PRIORITY_LEVELS.URGENT,
            },
          });
          outboxToCreate.push({
            id: cardEnv.eventId,
            aggregateId: cardId,
            eventType: cardEnv.eventType,
            schemaVersion: cardEnv.schemaVersion,
            routingKey: EVENT_TYPES.ADMIT_CARD_REQUESTED,
            priority: PRIORITY_LEVELS.URGENT,
            payload: cardEnv as unknown as Prisma.InputJsonValue,
            status: 'PENDING',
          });

          notificationItems.push({
            candidateId: a.candidateId,
            applicationId: a.applicationId,
            reallocated: true,
            oldRollNumber: prev.rollNumber,
            newRollNumber: realRoll,
            newCentreCode: meta.centre.code,
            newShiftCode: meta.shiftCode,
          });
          void hadCard;
        }

        if (reallocAppIdList.length > 0) {
          await tx.$executeRaw`
            UPDATE seat_allocations AS sa
            SET
              allocation_run_id = ${reallocRun.id}::uuid,
              centre_shift_id = u.shift_id,
              seat_number = u.seat_num,
              matched_preference = u.pref,
              roll_number = u.roll,
              status = 'ACTIVE',
              allocated_at = ${now}
            FROM unnest(
              ${reallocAppIdList}::uuid[],
              ${reallocShiftIds}::uuid[],
              ${reallocSeats}::int[],
              ${reallocPrefs}::int[],
              ${reallocRolls}::text[]
            ) AS u(app_id, shift_id, seat_num, pref, roll)
            WHERE sa.application_id = u.app_id
          `;
        }

        if (unallocatedAppIds.length > 0) {
          await tx.seatAllocation.updateMany({
            where: { applicationId: { in: unallocatedAppIds } },
            data: { status: 'CANCELLED' },
          });
          for (const u of computed.unallocated) {
            const prev = oldAllocByApp.get(u.applicationId)!;
            await tx.eligibleApplicant.update({
              where: { applicationId: u.applicationId },
              data: {
                eligibilityStatus: 'UNALLOCATED',
                unallocatedReason: `CENTRE_CANCELLED:${u.reason}`,
              },
            });
            notificationItems.push({
              candidateId: prev.candidateId,
              applicationId: u.applicationId,
              reallocated: false,
              oldRollNumber: prev.rollNumber,
              newRollNumber: null,
              newCentreCode: null,
              newShiftCode: null,
            });
          }
        }

        if (admitCardsToCreate.length > 0) {
          await tx.admitCard.createMany({ data: admitCardsToCreate });
        }

        const cancelPayload: CentreCancelledPayload = {
          cancellationRunId,
          centreId: centre.id,
          centreCode: centre.code,
          reason: params.reason.trim(),
          reallocatedCount: computed.allocations.length,
          unallocatedCount: computed.unallocated.length,
          cancelledAt: now.toISOString(),
          notifications: notificationItems,
        };
        const cancelEnv = createEventEnvelope({
          eventType: EVENT_TYPES.CENTRE_CANCELLED,
          schemaVersion: 1,
          correlationId,
          occurredAt: now,
          producer: 'examination-service',
          aggregateId: cancellationRunId,
          payload: cancelPayload,
        });
        outboxToCreate.push({
          id: cancelEnv.eventId,
          aggregateId: cancellationRunId,
          eventType: cancelEnv.eventType,
          schemaVersion: cancelEnv.schemaVersion,
          routingKey: EVENT_TYPES.CENTRE_CANCELLED,
          priority: PRIORITY_LEVELS.URGENT,
          payload: cancelEnv as unknown as Prisma.InputJsonValue,
          status: 'PENDING',
        });

        await tx.outboxEvent.createMany({ data: outboxToCreate });

        const runRecord = await tx.centreCancellationRun.create({
          data: {
            id: cancellationRunId,
            centreId: centre.id,
            centreCode: centre.code,
            reason: params.reason.trim(),
            affectedCount: affectedAllocations.length,
            reallocatedCount: computed.allocations.length,
            unallocatedCount: computed.unallocated.length,
            reissuedCardsCount: admitCardsToCreate.length,
            completedAt: now,
          },
        });

        return {
          cancellationRun: runRecord,
          reallocatedCount: computed.allocations.length,
          unallocatedCount: computed.unallocated.length,
          reissuedCardsCount: admitCardsToCreate.length,
        };
      },
      { timeout: 120_000 },
    );
  }

  async resetTestDataForScenario() {
    await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`DELETE FROM admit_cards`;
      await tx.$executeRaw`DELETE FROM admit_card_batch_runs`;
      await tx.$executeRaw`DELETE FROM seat_allocations`;
      await tx.$executeRaw`DELETE FROM allocation_runs`;
      await tx.$executeRaw`DELETE FROM eligible_applicants`;
      await tx.$executeRaw`DELETE FROM centre_shifts`;
      await tx.$executeRaw`DELETE FROM exam_centres`;
    });
  }
}
