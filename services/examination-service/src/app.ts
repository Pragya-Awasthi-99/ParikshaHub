import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  getCorrelationId,
  InjectableClock,
  type Logger,
  type ReadinessCheck,
  requireTestControlAuth,
  type TestControlConfig,
} from '@parikshahub/shared';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { ExamDomainError, ExaminationAllocationService } from './allocation-service';

export interface ExaminationAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
  allocationService?: ExaminationAllocationService;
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
      status: 'scenario-2-ready',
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
      asyncRoute(async (_req, res) => {
        const run = await svc.requestAllocationRun(getCorrelationId() ?? 'unknown');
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
        const items = await svc.listAllocations(limit);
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

    // Authorized test-only seed/reset controls for reproducible Scenario 2 / scale runs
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

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
