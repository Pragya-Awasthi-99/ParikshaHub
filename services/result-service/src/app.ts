import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  getCorrelationId,
  InjectableClock,
  type Logger,
  type ReadinessCheck,
  requireAuthRoles,
  requireInternalServiceAuth,
  requireTestControlAuth,
  resolveRequestAuth,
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
  jwtSecret?: string;
  internalServiceToken?: string;
  resultService?: ResultProjectionService;
}

const publishSchema = z.object({
  scope: z.string().min(2).max(48).optional(),
  normalisationRunId: z.string().uuid().optional(),
  publishAt: z.string().datetime().optional(),
  expectedCohortCount: z.number().int().positive().optional(),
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
  const jwtSecret = deps.jwtSecret ?? 'parikshahub-dev-jwt-secret-change-me';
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
    const publisherAuth = requireAuthRoles(
      ['CONTROLLER', 'EVALUATOR'],
      jwtSecret,
      deps.testControls,
    );

    app.post(
      '/api/v1/results/publications/publish',
      publisherAuth,
      asyncRoute(async (req, res) => {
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
      publisherAuth,
      asyncRoute(async (req, res) => {
        const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
        const items = await svc.listPublications(scope);
        res.json({ count: items.length, items });
      }),
    );

    app.get(
      '/api/v1/results/by-roll/:rollNumber',
      asyncRoute(async (req, res) => {
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        if (!auth.authenticated) {
          res.status(401).json({ error: 'Authentication required to view candidate results' });
          return;
        }
        const requestingCandidateId =
          auth.via === 'jwt' ? auth.claims.candidateId : undefined;
        const bypass =
          auth.via === 'test-control' ||
          (auth.via === 'jwt' && (auth.claims.role === 'CONTROLLER' || auth.claims.role === 'EVALUATOR'));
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

    app.post(
      '/internal/results/publish-due',
      requireTestControlAuth(deps.testControls),
      asyncRoute(async (_req, res) => {
        const promoted = await svc.publishDueScheduledRuns(getCorrelationId() ?? 'unknown');
        res.json({ promotedCount: promoted.length, promotedRunIds: promoted });
      }),
    );

    app.get(
      '/internal/results/publications/:publicationRunId/recipients',
      requireInternalServiceAuth({
        internalServiceToken: deps.internalServiceToken,
        testControls: deps.testControls,
        jwtSecret,
      }),
      asyncRoute(async (req, res) => {
        const out = await svc.getPublicationRecipients(req.params.publicationRunId!);
        res.json(out);
      }),
    );
  }

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
