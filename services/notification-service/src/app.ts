import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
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
import type { NotificationService } from './notification-service';

export interface NotificationAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
  jwtSecret?: string;
  notificationService?: NotificationService;
}

export function buildNotificationApp(deps: NotificationAppDeps) {
  const app = createBaseApp({
    serviceName: 'notification-service',
    logger: deps.logger,
    readinessChecks: deps.readinessChecks,
    clock: deps.clock,
    testControls: deps.testControls,
  });

  app.get('/api/v1/notifications/info', (_req, res) => {
    res.json({
      service: 'notification-service',
      domain: 'sms-whatsapp-and-signed-department-webhooks',
      status: 'integrated-reliable-dispatch',
    });
  });

  if (deps.notificationService) {
    const svc = deps.notificationService;
    const jwtSecret =
      deps.jwtSecret ?? process.env.AUTH_JWT_SECRET ?? 'parikshahub-dev-jwt-secret-change-me';
    const asyncRoute =
      (fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) =>
      (req: Request, res: Response, next: NextFunction) => {
        void fn(req, res, next).catch(next);
      };

    const readAuth = requireAuthRoles(
      ['CANDIDATE', 'CONTROLLER', 'EVALUATOR'],
      jwtSecret,
      deps.testControls,
    );
    const staffAuth = requireAuthRoles(['CONTROLLER', 'EVALUATOR'], jwtSecret, deps.testControls);
    const internalAuth = requireTestControlAuth(deps.testControls);

    app.get(
      '/api/v1/notifications/deliveries',
      readAuth,
      asyncRoute(async (req, res) => {
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        const claims = auth.authenticated && auth.via === 'jwt' ? auth.claims : undefined;
        const candidateId =
          claims?.role === 'CANDIDATE'
            ? claims.candidateId
            : typeof req.query.candidateId === 'string'
              ? req.query.candidateId
              : undefined;
        const result = await svc.listDeliveries({
          candidateId,
          eventType: typeof req.query.eventType === 'string' ? req.query.eventType : undefined,
          referenceId: typeof req.query.referenceId === 'string' ? req.query.referenceId : undefined,
          channel: typeof req.query.channel === 'string' ? req.query.channel : undefined,
          status: typeof req.query.status === 'string' ? req.query.status : undefined,
          page: req.query.page ? Number(req.query.page) : 1,
          limit: req.query.limit ? Number(req.query.limit) : 25,
        });
        res.json(result);
      }),
    );

    app.get(
      '/api/v1/notifications/summary',
      staffAuth,
      asyncRoute(async (req, res) => {
        const summary = await svc.getSummary({
          referenceId: typeof req.query.referenceId === 'string' ? req.query.referenceId : undefined,
          eventType: typeof req.query.eventType === 'string' ? req.query.eventType : undefined,
        });
        res.json(summary);
      }),
    );

    app.post(
      '/internal/notifications/reconcile-fallbacks',
      internalAuth,
      asyncRoute(async (req, res) => {
        const schema = z.object({
          forceAll: z.boolean().optional(),
          referenceId: z.string().optional(),
        });
        const parsed = schema.safeParse(req.body ?? {});
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await svc.reconcileUnconfirmedDeliveries(parsed.data);
        res.json(out);
      }),
    );

    app.post(
      '/internal/notifications/dispatch-batch',
      internalAuth,
      asyncRoute(async (req, res) => {
        const schema = z.object({
          eventType: z.string().min(1).default('RESULT_PUBLISHED'),
          referenceId: z.string().min(1),
          recipients: z.array(
            z.object({
              candidateId: z.string().uuid(),
              phone: z.string().optional(),
              message: z.string().min(1),
            }),
          ).max(2000),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await svc.dispatchSmsBatch(parsed.data);
        res.status(201).json(out);
      }),
    );
  }

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
