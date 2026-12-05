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
import { ApplicationPaymentService, DomainError } from './payment-service';

export interface ApplicationAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
  paymentService?: ApplicationPaymentService;
}

const registerCandidateSchema = z.object({
  email: z.string().email(),
  phone: z.string().min(8).max(20),
  fullName: z.string().min(2).max(120),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  category: z.enum(['GENERAL', 'OBC', 'EWS', 'SC', 'ST', 'PWD']),
  requiresGroundFloor: z.boolean().optional(),
  requiresScribe: z.boolean().optional(),
});

const submitApplicationSchema = z.object({
  candidateId: z.string().uuid(),
  districtPref1: z.string().min(1),
  districtPref2: z.string().min(1),
  districtPref3: z.string().min(1),
});

const callbackSchema = z.object({
  deliveryId: z.string().min(1),
  merchantTxnRef: z.string().min(1),
  gatewayTxnId: z.string().optional(),
  status: z.enum(['CAPTURED', 'FAILED']),
  amountInr: z.number().int().positive(),
  sentAt: z.string().optional(),
});

const uploadPhotoSchema = z.object({
  imageBase64: z.string().min(8),
});

function asyncRoute(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res, next).catch((err) => {
      if (err instanceof DomainError) {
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

export function buildApplicationApp(deps: ApplicationAppDeps) {
  const app = createBaseApp({
    serviceName: 'application-service',
    logger: deps.logger,
    readinessChecks: deps.readinessChecks,
    clock: deps.clock,
    testControls: deps.testControls,
  });

  app.get('/api/v1/applications/info', (_req, res) => {
    res.json({
      service: 'application-service',
      domain: 'candidate-registration-applications-fees',
      status: 'scenario-1-ready',
    });
  });

  if (deps.paymentService) {
    const svc = deps.paymentService;

    app.post(
      '/api/v1/candidates',
      asyncRoute(async (req, res) => {
        const parsed = registerCandidateSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const candidate = await svc.registerCandidate(parsed.data);
        res.status(201).json(candidate);
      }),
    );

    app.get(
      '/api/v1/candidates/:id',
      asyncRoute(async (req, res) => {
        const candidate = await svc.getCandidate(req.params.id!);
        res.json(candidate);
      }),
    );

    app.post(
      '/api/v1/candidates/:id/photo',
      asyncRoute(async (req, res) => {
        const parsed = uploadPhotoSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const result = await svc.uploadCandidatePhoto(
          req.params.id!,
          parsed.data.imageBase64,
          getCorrelationId() ?? 'unknown',
        );
        res.status(200).json(result);
      }),
    );

    app.get(
      '/api/v1/candidates/:id/photo',
      asyncRoute(async (req, res) => {
        const requesterId = req.header('x-candidate-id');
        const testAuth = isAuthorizedTestControl(
          req.header('x-test-control-token'),
          deps.testControls,
        );
        if (!testAuth.allowed) {
          if (!requesterId) {
            res.status(401).json({ error: 'X-Candidate-Id header required to view candidate photo' });
            return;
          }
          if (requesterId !== req.params.id) {
            res.status(403).json({ error: 'Forbidden: cannot access another candidate photo' });
            return;
          }
        }
        const { buffer, contentType } = await svc.getCandidatePhoto(req.params.id!);
        res.setHeader('content-type', contentType);
        res.status(200).send(buffer);
      }),
    );

    app.post(
      '/api/v1/applications',
      asyncRoute(async (req, res) => {
        const parsed = submitApplicationSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const application = await svc.submitApplication(
          parsed.data,
          getCorrelationId() ?? 'unknown',
        );
        res.status(201).json(application);
      }),
    );

    app.get(
      '/api/v1/applications/:id',
      asyncRoute(async (req, res) => {
        const application = await svc.getApplication(req.params.id!);
        res.json(application);
      }),
    );

    app.post(
      '/api/v1/applications/:id/payments',
      asyncRoute(async (req, res) => {
        const idempotencyKey =
          req.header('idempotency-key') ??
          (typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey : '');
        const result = await svc.initiatePayment(
          req.params.id!,
          idempotencyKey,
          getCorrelationId() ?? 'unknown',
        );
        res.status(result.statusCode).json(result);
      }),
    );

    app.post(
      '/api/v1/payments/callback',
      asyncRoute(async (req, res) => {
        const parsed = callbackSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const result = await svc.processCallback(
          parsed.data,
          getCorrelationId() ?? 'unknown',
        );
        res.status(200).json(result);
      }),
    );

    app.post(
      '/api/v1/payments/:intentId/reconcile',
      asyncRoute(async (req, res) => {
        const reconciled = await svc.reconcilePaymentIntent(
          req.params.intentId!,
          getCorrelationId() ?? 'unknown',
        );
        res.status(200).json(reconciled);
      }),
    );
  }

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
