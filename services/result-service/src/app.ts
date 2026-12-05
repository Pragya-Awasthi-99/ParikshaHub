import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  getCorrelationId,
  InjectableClock,
  isAuthorizedTestControl,
  type Logger,
  type ReadinessCheck,
  type TestControlConfig,
} from '@parikshahub/shared';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { ResultDomainError, type ResultProjectionService } from './result-service';

export interface ResultAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
  resultService?: ResultProjectionService;
}

const publishSchema = z.object({
  scope: z.string().min(2).max(48).optional(),
  normalisationRunId: z.string().uuid().optional(),
  publishAt: z.string().datetime().optional(),
});

function asyncRoute(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res, next).catch((err) => {
      if (err instanceof ResultDomainError) {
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

export function buildResultApp(deps: ResultAppDeps) {
  const app = createBaseApp({
    serviceName: 'result-service',
    logger: deps.logger,
    readinessChecks: deps.readinessChecks,
    clock: deps.clock,
    testControls: deps.testControls,
  });

  app.get('/api/v1/results/info', (_req, res) => {
    res.json({
      service: 'result-service',
      domain: 'merit-publication-revisions-read-models',
      status: 'scenario-10-ready',
    });
  });

  if (deps.resultService) {
    const svc = deps.resultService;

    app.post(
      '/api/v1/results/publications/publish',
      asyncRoute(async (req, res) => {
        const isController = req.header('x-admin-role')?.toUpperCase() === 'CONTROLLER';
        if (
          !isController &&
          !isAuthorizedTestControl(req.header('x-test-control-token'), deps.testControls).allowed
        ) {
          res.status(403).json({ error: 'Publishing results requires CONTROLLER authorization' });
          return;
        }
        const parsed = publishSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await svc.publishResultRun(parsed.data, getCorrelationId() ?? 'unknown');
        res.status(200).json(out);
      }),
    );

    app.get(
      '/api/v1/results/publications',
      asyncRoute(async (req, res) => {
        const isController = req.header('x-admin-role')?.toUpperCase() === 'CONTROLLER';
        if (
          !isController &&
          !isAuthorizedTestControl(req.header('x-test-control-token'), deps.testControls).allowed
        ) {
          res.status(403).json({ error: 'Publication runs require CONTROLLER authorization' });
          return;
        }
        const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
        const items = await svc.listPublications(scope);
        res.json({ count: items.length, items });
      }),
    );

    app.get(
      '/api/v1/results/by-roll/:rollNumber',
      asyncRoute(async (req, res) => {
        const requestingCandidateId = req.header('x-candidate-id');
        const bypass = isAuthorizedTestControl(
          req.header('x-test-control-token'),
          deps.testControls,
        ).allowed;
        const result = await svc.getCandidateResultByRoll(
          req.params.rollNumber!,
          requestingCandidateId,
          bypass,
        );
        res.json(result);
      }),
    );

    app.get(
      '/api/v1/results/merit',
      asyncRoute(async (req, res) => {
        const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
        const merit = await svc.getPublishedMerit(scope);
        res.json(merit);
      }),
    );
  }

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
