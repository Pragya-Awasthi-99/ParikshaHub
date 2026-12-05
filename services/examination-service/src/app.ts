import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  getCorrelationId,
  InjectableClock,
  isAuthorizedTestControl,
  type Logger,
  type ReadinessCheck,
  requireTestControlAuth,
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

function assertCandidateAccess(
  req: Request,
  res: Response,
  expectedCandidateId: string,
  testControls: TestControlConfig,
): boolean {
  const testAuth = isAuthorizedTestControl(req.header('x-test-control-token'), testControls);
  if (testAuth.allowed) return true;

  const requester = req.header('x-candidate-id') ?? (typeof req.query.candidateId === 'string' ? req.query.candidateId : undefined);
  if (!requester) {
    res.status(401).json({ error: 'X-Candidate-Id header required to access candidate admit card' });
    return false;
  }
  if (requester !== expectedCandidateId) {
    res.status(403).json({ error: 'Forbidden: cannot access another candidate admit card' });
    return false;
  }
  return true;
}

export function buildExaminationApp(deps: ExaminationAppDeps) {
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

    app.get(
      '/api/v1/examination/capacity',
      asyncRoute(async (_req, res) => {
        const summary = await svc.getCapacitySummary();
        res.json(summary);
      }),
    );

    app.post(
      '/api/v1/examination/allocations/run',
      asyncRoute(async (req, res) => {
        const incremental = req.body?.incremental === true;
        const run = await svc.requestAllocationRun(getCorrelationId() ?? 'unknown', incremental);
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
      '/api/v1/examination/allocations',
      asyncRoute(async (req, res) => {
        const limit = Number(req.query.limit ?? 100) || 100;
        const centreCode = typeof req.query.centreCode === 'string' ? req.query.centreCode : undefined;
        const items = await svc.listAllocations(limit, centreCode);
        res.json({ count: items.length, items });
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
        const result = await cards.startBatchGeneration(
          getCorrelationId() ?? 'unknown',
          allocationRunId,
        );
        res.status(202).json(result);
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
        if (!assertCandidateAccess(req, res, card.candidateId, deps.testControls)) return;
        res.json(card);
      }),
    );

    app.get(
      '/api/v1/examination/admit-cards/:applicationId/download',
      asyncRoute(async (req, res) => {
        const card = await cards.getCandidateCardStatus(req.params.applicationId!);
        if (!assertCandidateAccess(req, res, card.candidateId, deps.testControls)) return;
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
