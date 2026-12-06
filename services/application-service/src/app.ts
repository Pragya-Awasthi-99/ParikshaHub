import {
  assertJwtCandidateAccess,
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  getCorrelationId,
  InjectableClock,
  type Logger,
  type ReadinessCheck,
  requireAuthRoles,
  requireInternalServiceAuth,
  resolveRequestAuth,
  SESSION_COOKIE_NAME,
  type TestControlConfig,
} from '@parikshahub/shared';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { type AuthService, DEMO_ACCOUNTS_METADATA } from './auth-service';
import { ApplicationPaymentService, DomainError } from './payment-service';

export interface ApplicationAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
  jwtSecret?: string;
  internalServiceToken?: string;
  paymentService?: ApplicationPaymentService;
  authService?: AuthService;
}

const registerAuthSchema = z.object({
  email: z.string().email(),
  phone: z.string().min(8).max(20),
  fullName: z.string().min(2).max(120),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  category: z.enum(['GENERAL', 'OBC', 'EWS', 'SC', 'ST', 'PWD']),
  isPwd: z.boolean().optional(),
  requiresGroundFloor: z.boolean().optional(),
  requiresScribe: z.boolean().optional(),
  password: z.string().min(6).max(100),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const registerCandidateSchema = z.object({
  email: z.string().email(),
  phone: z.string().min(8).max(20),
  fullName: z.string().min(2).max(120),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  category: z.enum(['GENERAL', 'OBC', 'EWS', 'SC', 'ST', 'PWD']),
  isPwd: z.boolean().optional(),
  requiresGroundFloor: z.boolean().optional(),
  requiresScribe: z.boolean().optional(),
});

const updateCandidateProfileSchema = z.object({
  phone: z.string().min(8).max(20).optional(),
  fullName: z.string().min(2).max(120).optional(),
  dob: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  category: z.enum(['GENERAL', 'OBC', 'EWS', 'SC', 'ST', 'PWD']).optional(),
  isPwd: z.boolean().optional(),
  requiresGroundFloor: z.boolean().optional(),
  requiresScribe: z.boolean().optional(),
});

const applicationDraftSchema = z.object({
  step: z.number().int().min(1).max(6),
  districtPref1: z.string().min(1).max(32).optional(),
  districtPref2: z.string().min(1).max(32).optional(),
  districtPref3: z.string().min(1).max(32).optional(),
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
      status: 'integrated-auth-ready',
    });
  });

  const jwtSecret = deps.jwtSecret ?? 'parikshahub-dev-jwt-secret-change-me';

  if (deps.authService) {
    const authSvc = deps.authService;

    app.get('/api/v1/auth/demo-accounts', (_req, res) => {
      if (!deps.testControls.enableTestControls) {
        res.status(404).json({ error: 'Demo accounts disabled outside test/demo environment' });
        return;
      }
      res.json({ accounts: DEMO_ACCOUNTS_METADATA });
    });

    app.post(
      '/api/v1/auth/register',
      asyncRoute(async (req, res) => {
        const parsed = registerAuthSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await authSvc.registerCandidate(parsed.data);
        const isHttps = req.secure || req.header('x-forwarded-proto') === 'https';
        res.cookie(SESSION_COOKIE_NAME, out.token, {
          httpOnly: true,
          sameSite: 'lax',
          secure: isHttps,
          path: '/',
          maxAge: 24 * 60 * 60 * 1000,
        });
        res.status(201).json({ user: out.user, candidate: out.candidate, token: out.token });
      }),
    );

    app.post(
      '/api/v1/auth/login',
      asyncRoute(async (req, res) => {
        const parsed = loginSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await authSvc.login(parsed.data.email, parsed.data.password);
        const isHttps = req.secure || req.header('x-forwarded-proto') === 'https';
        res.cookie(SESSION_COOKIE_NAME, out.token, {
          httpOnly: true,
          sameSite: 'lax',
          secure: isHttps,
          path: '/',
          maxAge: 24 * 60 * 60 * 1000,
        });
        res.status(200).json({ user: out.user, candidate: out.candidate ?? null, token: out.token });
      }),
    );

    app.post('/api/v1/auth/logout', (req, res) => {
      const isHttps = req.secure || req.header('x-forwarded-proto') === 'https';
      res.clearCookie(SESSION_COOKIE_NAME, { path: '/', secure: isHttps, sameSite: 'lax' });
      res.status(200).json({ loggedOut: true });
    });

    app.get(
      '/api/v1/auth/me',
      asyncRoute(async (req, res) => {
        const resolved = resolveRequestAuth(req, jwtSecret, deps.testControls);
        if (!resolved.authenticated || resolved.via !== 'jwt') {
          res.status(401).json({ error: 'Not signed in' });
          return;
        }
        const me = await authSvc.getMe(resolved.claims);
        res.json(me);
      }),
    );
  }

  if (deps.paymentService) {
    const svc = deps.paymentService;

    app.get(
      '/api/v1/applications/summary',
      requireAuthRoles(['CONTROLLER'], jwtSecret, deps.testControls),
      asyncRoute(async (_req, res) => {
        const summary = await svc.getDashboardSummary();
        res.json(summary);
      }),
    );

    app.get(
      '/api/v1/applications/payment-ledger',
      requireAuthRoles(['CONTROLLER', 'SCANNING_OPERATOR', 'EVALUATOR'], jwtSecret, deps.testControls),
      asyncRoute(async (req, res) => {
        const page = Number(req.query.page ?? 1) || 1;
        const limit = Number(req.query.limit ?? 25) || 25;
        const search = typeof req.query.search === 'string' ? req.query.search : undefined;
        const out = await svc.listPaymentLedger({ page, limit, search });
        res.json(out);
      }),
    );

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
        if (
          !assertJwtCandidateAccess(req, res, req.params.id!, jwtSecret, deps.testControls, {
            allowController: true,
            resourceLabel: 'candidate profile',
          })
        ) {
          return;
        }
        const candidate = await svc.getCandidate(req.params.id!);
        res.json(candidate);
      }),
    );

    app.patch(
      '/api/v1/candidates/:id',
      asyncRoute(async (req, res) => {
        if (
          !assertJwtCandidateAccess(req, res, req.params.id!, jwtSecret, deps.testControls, {
            resourceLabel: 'candidate profile',
          })
        ) {
          return;
        }
        const parsed = updateCandidateProfileSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const updated = await svc.updateCandidateProfile(req.params.id!, parsed.data);
        res.json(updated);
      }),
    );

    app.get(
      '/api/v1/candidates/:id/draft',
      asyncRoute(async (req, res) => {
        if (
          !assertJwtCandidateAccess(req, res, req.params.id!, jwtSecret, deps.testControls, {
            resourceLabel: 'application draft',
          })
        ) {
          return;
        }
        const draft = await svc.getApplicationDraft(req.params.id!);
        res.json({ draft });
      }),
    );

    app.put(
      '/api/v1/candidates/:id/draft',
      asyncRoute(async (req, res) => {
        if (
          !assertJwtCandidateAccess(req, res, req.params.id!, jwtSecret, deps.testControls, {
            resourceLabel: 'application draft',
          })
        ) {
          return;
        }
        const parsed = applicationDraftSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const draft = await svc.saveApplicationDraft(req.params.id!, parsed.data);
        res.json({ draft });
      }),
    );

    app.post(
      '/api/v1/candidates/:id/photo',
      asyncRoute(async (req, res) => {
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        if (auth.authenticated && auth.via === 'jwt' && auth.claims.role === 'CANDIDATE' && auth.claims.candidateId !== req.params.id) {
          res.status(403).json({ error: 'Forbidden: cannot modify another candidate photo' });
          return;
        }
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
        if (!assertJwtCandidateAccess(req, res, req.params.id!, jwtSecret, deps.testControls, { resourceLabel: 'candidate photo' })) {
          return;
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
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        if (auth.authenticated && auth.via === 'jwt' && auth.claims.role === 'CANDIDATE' && auth.claims.candidateId !== parsed.data.candidateId) {
          res.status(403).json({ error: 'Forbidden: cannot submit application for another candidate' });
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
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        if (auth.authenticated && auth.via === 'jwt' && auth.claims.role === 'CANDIDATE' && auth.claims.candidateId !== application.candidateId) {
          res.status(403).json({ error: 'Forbidden: cannot view another candidate application' });
          return;
        }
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

    const payObjectionHandler = asyncRoute(async (req, res) => {
      const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
      const claims = auth.authenticated && auth.via === 'jwt' ? auth.claims : undefined;
      const bodyCandidateId =
        typeof req.body?.candidateId === 'string' ? req.body.candidateId : undefined;
      const candidateId =
        claims?.role === 'CANDIDATE' ? claims.candidateId : bodyCandidateId ?? claims?.candidateId;
      if (!candidateId) {
        res.status(400).json({ error: 'candidateId is required' });
        return;
      }
      const headerKey = req.header('idempotency-key')?.trim();
      const bodyKey =
        typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : undefined;
      const result = await svc.payObjectionFee({
        objectionId: req.params.objectionId!,
        candidateId,
        idempotencyKey: headerKey || bodyKey,
        correlationId: getCorrelationId() ?? 'unknown',
      });
      res.status(result.deduplicated ? 200 : 201).json(result);
    });

    app.post(
      '/api/v1/payments/objections/:objectionId/pay',
      requireAuthRoles(['CANDIDATE', 'CONTROLLER'], jwtSecret, deps.testControls),
      payObjectionHandler,
    );
    app.post(
      '/api/v1/objections/:objectionId/pay',
      requireAuthRoles(['CANDIDATE', 'CONTROLLER'], jwtSecret, deps.testControls),
      payObjectionHandler,
    );

    const getObjectionPaymentHandler = asyncRoute(async (req, res) => {
      const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
      const claims = auth.authenticated && auth.via === 'jwt' ? auth.claims : undefined;
      const requesterCandidateId = claims?.role === 'CANDIDATE' ? claims.candidateId : undefined;
      const result = await svc.getObjectionPayment(req.params.objectionId!, requesterCandidateId);
      res.json(result);
    });

    app.get(
      '/api/v1/payments/objections/:objectionId',
      requireAuthRoles(['CANDIDATE', 'CONTROLLER', 'EVALUATOR'], jwtSecret, deps.testControls),
      getObjectionPaymentHandler,
    );
    app.get(
      '/api/v1/objections/:objectionId/payment',
      requireAuthRoles(['CANDIDATE', 'CONTROLLER', 'EVALUATOR'], jwtSecret, deps.testControls),
      getObjectionPaymentHandler,
    );

    app.get(
      '/api/v1/payments/objections',
      requireAuthRoles(['CANDIDATE', 'CONTROLLER'], jwtSecret, deps.testControls),
      asyncRoute(async (req, res) => {
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        const claims = auth.authenticated && auth.via === 'jwt' ? auth.claims : undefined;
        const candidateId =
          claims?.role === 'CANDIDATE'
            ? claims.candidateId
            : typeof req.query.candidateId === 'string'
              ? req.query.candidateId
              : undefined;
        const page = req.query.page ? Number(req.query.page) : 1;
        const limit = req.query.limit ? Number(req.query.limit) : 25;
        const result = await svc.listObjectionPayments({ candidateId, page, limit });
        res.json(result);
      }),
    );

    app.post(
      '/internal/applications/contacts',
      requireInternalServiceAuth({
        internalServiceToken: deps.internalServiceToken,
        testControls: deps.testControls,
        jwtSecret,
      }),
      asyncRoute(async (req, res) => {
        const schema = z.object({
          candidateIds: z.array(z.string().uuid()).max(2000),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const contacts = await svc.getCandidateContacts(parsed.data.candidateIds);
        res.json({ count: contacts.length, contacts });
      }),
    );
  }

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
