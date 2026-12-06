import {
  assertJwtCandidateAccess,
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  getCorrelationId,
  InjectableClock,
  type Logger,
  type ReadinessCheck,
  requireAuthRoles,
  requireTestControlAuth,
  resolveRequestAuth,
  type TestControlConfig,
} from '@parikshahub/shared';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { AdmitCardService } from './admit-card-service';
import { ExamDomainError, ExaminationAllocationService } from './allocation-service';

export interface ExaminationAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
  jwtSecret?: string;
  allocationService?: ExaminationAllocationService;
  admitCardService?: AdmitCardService;
}

const createCentreSchema = z.object({
  code: z.string().min(2).max(32),
  name: z.string().min(2).max(120),
  districtCode: z.string().min(2).max(16),
  shifts: z
    .array(
      z.object({
        shiftCode: z.enum(['SHIFT_1', 'SHIFT_2', 'SHIFT_3']),
        startsAt: z.string().datetime(),
        totalSeats: z.number().int().min(0).max(5000),
        groundFloorSeats: z.number().int().min(0).max(5000),
        scribeSeats: z.number().int().min(0).max(5000),
      }),
    )
    .min(1),
});

const bulkApplicantsSchema = z.object({
  applicants: z
    .array(
      z.object({
        applicationId: z.string().uuid(),
        applicationNumber: z.string().min(1),
        candidateId: z.string().uuid(),
        fullName: z.string().optional(),
        dob: z.string().optional(),
        photoKey: z.string().nullable().optional(),
        districtPref1: z.string().min(2),
        districtPref2: z.string().min(2),
        districtPref3: z.string().min(2),
        requiresGroundFloor: z.boolean(),
        requiresScribe: z.boolean(),
        submittedAt: z.string().datetime(),
        confirmedAt: z.string().datetime(),
      }),
    )
    .min(1)
    .max(25000),
});

function asyncRoute(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res, next).catch((err) => {
      if (err instanceof ExamDomainError) {
        res.status(err.statusCode).json({
          error: err.message,
          details: err.details,
          correlationId: getCorrelationId(),
        });
        return;
      }
      next(err);
    });
  };
}

export function buildExaminationApp(deps: ExaminationAppDeps) {
  const jwtSecret = deps.jwtSecret ?? 'parikshahub-dev-jwt-secret-change-me';
  const app = createBaseApp({
    serviceName: 'examination-service',
    logger: deps.logger,
    readinessChecks: deps.readinessChecks,
    clock: deps.clock,
    testControls: deps.testControls,
  });

  app.get('/api/v1/examination/info', (_req, res) => {
    res.json({
      service: 'examination-service',
      domain: 'centres-allocation-attendance-admit-cards',
      status: 'scenario-4-ready',
    });
  });

  if (deps.allocationService) {
    const svc = deps.allocationService;
    const testAuth = requireTestControlAuth(deps.testControls);

    app.post(
      '/api/v1/examination/centres',
      asyncRoute(async (req, res) => {
        const parsed = createCentreSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const centre = await svc.createCentre(parsed.data);
        res.status(201).json(centre);
      }),
    );

    app.get(
      '/api/v1/examination/centres',
      asyncRoute(async (_req, res) => {
        const centres = await svc.listCentres();
        res.json({ count: centres.length, items: centres });
      }),
    );

    app.post(
      '/api/v1/examination/centres/:centreId/cancel',
      requireAuthRoles(['CONTROLLER'], jwtSecret, deps.testControls),
      asyncRoute(async (req, res) => {
        const parsed = z
          .object({
            reason: z.string().min(3).max(300),
            targetDistrictCodes: z.array(z.string().min(2)).optional(),
          })
          .safeParse(req.body ?? {});
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const result = await svc.cancelCentreAndReallocate(
          {
            centreIdOrCode: req.params.centreId!,
            reason: parsed.data.reason,
            targetDistrictCodes: parsed.data.targetDistrictCodes,
          },
          getCorrelationId() ?? 'unknown',
        );
        res.status(200).json(result);
      }),
    );

    app.get(
      '/api/v1/examination/cancellations',
      requireAuthRoles(['CONTROLLER'], jwtSecret, deps.testControls),
      asyncRoute(async (_req, res) => {
        const items = await svc.listCancellationRuns();
        res.json({ count: items.length, items });
      }),
    );

    app.get(
      '/api/v1/examination/capacity',
      asyncRoute(async (req, res) => {
        const rawDistricts =
          typeof req.query.districtCodes === 'string'
            ? req.query.districtCodes.split(',').map((s) => s.trim()).filter(Boolean)
            : undefined;
        const summary = await svc.getCapacitySummary(rawDistricts);
        res.json(summary);
      }),
    );

    app.post(
      '/api/v1/examination/allocations/run',
      asyncRoute(async (req, res) => {
        const incremental = req.body?.incremental === true;
        const districtCodes = Array.isArray(req.body?.districtCodes)
          ? (req.body.districtCodes as unknown[]).filter((x): x is string => typeof x === 'string')
          : undefined;
        const applicationIds = Array.isArray(req.body?.applicationIds)
          ? (req.body.applicationIds as unknown[]).filter((x): x is string => typeof x === 'string')
          : undefined;
        const run = await svc.requestAllocationRun(getCorrelationId() ?? 'unknown', incremental, {
          districtCodes,
          applicationIds,
        });
        res.status(202).json(run);
      }),
    );

    app.get(
      '/api/v1/examination/allocations/runs',
      asyncRoute(async (_req, res) => {
        const runs = await svc.listAllocationRuns();
        res.json({ count: runs.length, items: runs });
      }),
    );

    app.get(
      '/api/v1/examination/allocations/runs/:runId',
      asyncRoute(async (req, res) => {
        const run = await svc.getAllocationRun(req.params.runId!);
        res.json(run);
      }),
    );

    app.get(
      '/api/v1/examination/overview',
      requireAuthRoles(['CONTROLLER'], jwtSecret, deps.testControls),
      asyncRoute(async (_req, res) => {
        const overview = await svc.getOverviewStats();
        res.json(overview);
      }),
    );

    app.get(
      '/api/v1/examination/allocations',
      asyncRoute(async (req, res) => {
        const limit = Math.min(Math.max(Number(req.query.limit ?? 100) || 100, 1), 500);
        const page = Math.max(Number(req.query.page ?? 1) || 1, 1);
        const centreCode = typeof req.query.centreCode === 'string' ? req.query.centreCode : undefined;
        const shiftCode = typeof req.query.shiftCode === 'string' ? req.query.shiftCode : undefined;
        const status = typeof req.query.status === 'string' ? req.query.status : undefined;
        const search = typeof req.query.search === 'string' ? req.query.search : undefined;
        const [items, totalCount] = await Promise.all([
          svc.listAllocations(limit, centreCode, search, page, shiftCode, status),
          svc.countAllocations(centreCode, search, shiftCode, status),
        ]);
        const totalPages = Math.max(1, Math.ceil(totalCount / limit));
        res.json({
          count: items.length,
          totalCount,
          page,
          limit,
          totalPages,
          hasMore: page < totalPages,
          items,
        });
      }),
    );

    app.post(
      '/api/v1/examination/allocations/resolve-rolls',
      asyncRoute(async (req, res) => {
        const parsed = z.object({ rollNumbers: z.array(z.string().min(1)).min(1).max(1000) }).safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const items = await svc.resolveRollNumbers(parsed.data.rollNumbers);
        res.json({ count: items.length, items });
      }),
    );

    app.get(
      '/api/v1/examination/allocations/by-application/:applicationId',
      asyncRoute(async (req, res) => {
        const result = await svc.getAllocationByApplication(req.params.applicationId!);
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        if (auth.authenticated && auth.via === 'jwt' && auth.claims.role === 'CANDIDATE' && auth.claims.candidateId !== result.applicant.candidateId) {
          res.status(403).json({ error: 'Forbidden: cannot view another candidate allocation' });
          return;
        }
        res.json(result);
      }),
    );

    app.post(
      '/internal/examination/applicants/bulk',
      testAuth,
      asyncRoute(async (req, res) => {
        const parsed = bulkApplicantsSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await svc.seedEligibleApplicantsBulk(parsed.data.applicants);
        res.status(201).json(out);
      }),
    );

    app.post(
      '/internal/examination/reset',
      testAuth,
      asyncRoute(async (_req, res) => {
        await svc.resetTestDataForScenario();
        res.json({ reset: true });
      }),
    );
  }

  if (deps.admitCardService) {
    const cards = deps.admitCardService;

    app.post(
      '/api/v1/examination/admit-cards/generate',
      asyncRoute(async (req, res) => {
        const allocationRunId =
          typeof req.body?.allocationRunId === 'string' ? req.body.allocationRunId : undefined;
        const districtCode =
          typeof req.body?.districtCode === 'string' ? req.body.districtCode : undefined;
        const delayMs =
          typeof req.body?.delayMs === 'number' && req.body.delayMs >= 0
            ? Math.min(Math.floor(req.body.delayMs), 2000)
            : undefined;
        const result = await cards.startBatchGeneration(
          getCorrelationId() ?? 'unknown',
          allocationRunId,
          districtCode,
          delayMs,
        );
        res.status(202).json(result);
      }),
    );

    app.post(
      '/api/v1/examination/admit-cards/generate-targeted',
      requireAuthRoles(['CONTROLLER'], jwtSecret, deps.testControls),
      asyncRoute(async (req, res) => {
        const parsed = z
          .object({
            applicationIds: z.array(z.string().uuid()).min(1).max(100),
            regenerateIfIssued: z.boolean().optional(),
          })
          .safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const result = await cards.generateTargetedCards(
          parsed.data,
          getCorrelationId() ?? 'unknown',
        );
        res.status(result.queuedCount > 0 ? 202 : 200).json(result);
      }),
    );

    app.post(
      '/api/v1/examination/admit-cards/regenerate/:applicationId',
      asyncRoute(async (req, res) => {
        const existing = await cards.getCandidateCardStatus(req.params.applicationId!).catch(() => null);
        if (existing) {
          if (!assertJwtCandidateAccess(req, res, existing.candidateId, jwtSecret, deps.testControls, { allowController: true, resourceLabel: 'admit card' })) return;
        } else {
          const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
          if (!auth.authenticated) {
            res.status(401).json({ error: 'Authentication required' });
            return;
          }
        }
        const photoKey = typeof req.body?.photoKey === 'string' ? req.body.photoKey : undefined;
        const card = await cards.triggerPriorityRegenerationForApplication(
          req.params.applicationId!,
          getCorrelationId() ?? 'unknown',
          photoKey,
        );
        res.status(202).json(card);
      }),
    );

    app.get(
      '/api/v1/examination/admit-cards',
      requireAuthRoles(['CONTROLLER'], jwtSecret, deps.testControls),
      asyncRoute(async (req, res) => {
        const search = typeof req.query.search === 'string' ? req.query.search : undefined;
        const status = typeof req.query.status === 'string' ? req.query.status : undefined;
        const page = Number(req.query.page ?? 1) || 1;
        const limit = Number(req.query.limit ?? 25) || 25;
        const list = await cards.listAdmitCards({ search, status, page, limit });
        res.json(list);
      }),
    );

    app.get(
      '/api/v1/examination/admit-cards/batches',
      asyncRoute(async (_req, res) => {
        const items = await cards.listBatches();
        res.json({ count: items.length, items });
      }),
    );

    app.get(
      '/api/v1/examination/admit-cards/batches/:batchId',
      asyncRoute(async (req, res) => {
        const status = await cards.getBatchStatus(req.params.batchId!);
        res.json(status);
      }),
    );

    app.get(
      '/api/v1/examination/admit-cards/verify/:qrToken',
      asyncRoute(async (req, res) => {
        const verification = await cards.verifyQrToken(req.params.qrToken!);
        res.status(verification.valid ? 200 : 404).json(verification);
      }),
    );

    app.get(
      '/api/v1/examination/admit-cards/by-application/:applicationId',
      asyncRoute(async (req, res) => {
        const card = await cards.getCandidateCardStatus(req.params.applicationId!);
        if (!assertJwtCandidateAccess(req, res, card.candidateId, jwtSecret, deps.testControls, { allowController: true, resourceLabel: 'admit card' })) return;
        res.json(card);
      }),
    );

    app.get(
      '/api/v1/examination/admit-cards/:applicationId/download',
      asyncRoute(async (req, res) => {
        const card = await cards.getCandidateCardStatus(req.params.applicationId!);
        if (!assertJwtCandidateAccess(req, res, card.candidateId, jwtSecret, deps.testControls, { allowController: true, resourceLabel: 'admit card' })) return;
        const pdf = await cards.getCandidateCardPdf(req.params.applicationId!);
        res.setHeader('content-type', 'application/pdf');
        res.setHeader(
          'content-disposition',
          `inline; filename="${pdf.rollNumber}-v${pdf.cardVersion}.pdf"`,
        );
        res.status(200).send(pdf.buffer);
      }),
    );
  }

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
