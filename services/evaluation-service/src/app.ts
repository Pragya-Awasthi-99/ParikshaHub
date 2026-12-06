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
import { EvalDomainError, type RollResolver, SheetIngestionService } from './ingestion-service';
import type { ObjectionService } from './objection-service';
import type { ScoringAndNormalisationService } from './scoring-service';

export interface EvaluationAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
  jwtSecret?: string;
  internalServiceToken?: string;
  rollResolver?: RollResolver;
  ingestionService?: SheetIngestionService;
  scoringService?: ScoringAndNormalisationService;
  objectionService?: ObjectionService;
}

const initBatchSchema = z.object({
  hubCode: z.string().min(2).max(32),
  batchKey: z.string().min(3).max(120),
  examScope: z.string().min(2).max(48).optional(),
  centreCode: z.string().min(2).max(32),
  shiftCode: z.string().min(2).max(16),
  expectedCount: z.number().int().positive().max(10000),
  manifestSha256: z.string().length(64).optional(),
});

const uploadSheetSchema = z.object({
  rollNumber: z.string().min(3),
  sequenceNo: z.number().int().positive(),
  imageSha256: z.string().length(64),
  imageBase64: z.string().min(8),
});

const chunkSchema = z.object({
  totalChunks: z.number().int().positive().max(100),
  chunkBase64: z.string().min(1),
});

const commitChunksSchema = z.object({
  sequenceNo: z.number().int().positive(),
  imageSha256: z.string().length(64),
});

const answerKeyQuestionSchema = z.object({
  questionNo: z.number().int().min(1).max(150),
  correctOptions: z.array(z.enum(['A', 'B', 'C', 'D'])),
  isDropped: z.boolean().default(false),
});

const createAnswerKeySchema = z.object({
  scope: z.string().min(2).max(48).optional(),
  shiftCode: z.string().min(2).max(16),
  stage: z.enum(['PROVISIONAL', 'REVISED']).default('PROVISIONAL'),
  revisionReason: z.string().max(300).optional(),
  questions: z.array(answerKeyQuestionSchema).length(150),
  chunkSize: z.number().int().positive().optional(),
  chunkDelayMs: z.number().int().min(0).max(5000).optional(),
});

const reviseAnswerKeySchema = z.object({
  scope: z.string().min(2).max(48).optional(),
  shiftCode: z.string().min(2).max(16),
  revisionReason: z.string().min(3).max(300),
  changes: z
    .array(
      z.object({
        questionNo: z.number().int().min(1).max(150),
        correctOptions: z.array(z.enum(['A', 'B', 'C', 'D'])).optional(),
        isDropped: z.boolean().optional(),
      }),
    )
    .min(1)
    .max(150),
  chunkSize: z.number().int().positive().optional(),
  chunkDelayMs: z.number().int().min(0).max(5000).optional(),
});

function asyncRoute(fn: (req: Request, res: Response, next: NextFunction) => Promise<void>) {
  return (req: Request, res: Response, next: NextFunction) => {
    void fn(req, res, next).catch((err) => {
      if (err instanceof EvalDomainError) {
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

export function buildEvaluationApp(deps: EvaluationAppDeps) {
  const jwtSecret = deps.jwtSecret ?? 'parikshahub-dev-jwt-secret-change-me';
  const app = createBaseApp({
    serviceName: 'evaluation-service',
    logger: deps.logger,
    readinessChecks: deps.readinessChecks,
    clock: deps.clock,
    testControls: deps.testControls,
  });

  app.get('/api/v1/evaluation/info', (_req, res) => {
    res.json({
      service: 'evaluation-service',
      domain: 'sheet-ingestion-answer-keys-objections-scoring-normalisation',
      status: 'scenario-10-ready',
    });
  });

  if (deps.ingestionService) {
    const svc = deps.ingestionService;
    const staffAlertAuth = requireAuthRoles(
      ['CONTROLLER', 'EVALUATOR', 'SCANNING_OPERATOR'],
      jwtSecret,
      deps.testControls,
    );
    const ingestInternalAuth = requireTestControlAuth(deps.testControls);

    app.post(
      '/api/v1/evaluation/batches/init',
      asyncRoute(async (req, res) => {
        const parsed = initBatchSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await svc.initBatchSession(parsed.data);
        res.status(out.resumed ? 200 : 201).json(out);
      }),
    );

    app.get(
      '/api/v1/evaluation/batches',
      asyncRoute(async (_req, res) => {
        const items = await svc.listBatches();
        res.json({ count: items.length, items });
      }),
    );

    app.get(
      '/api/v1/evaluation/batches/:batchId',
      asyncRoute(async (req, res) => {
        const status = await svc.getBatchStatus(req.params.batchId!);
        res.json(status);
      }),
    );

    app.post(
      '/api/v1/evaluation/batches/:batchId/sheets',
      asyncRoute(async (req, res) => {
        const parsed = uploadSheetSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const result = await svc.uploadSheet(
          req.params.batchId!,
          parsed.data,
          getCorrelationId() ?? 'unknown',
        );
        res.status(result.deduplicated ? 200 : 201).json(result);
      }),
    );

    app.put(
      '/api/v1/evaluation/batches/:batchId/sheets/:rollNumber/chunks/:chunkIndex',
      asyncRoute(async (req, res) => {
        const parsed = chunkSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await svc.uploadSheetChunk(
          req.params.batchId!,
          req.params.rollNumber!,
          Number(req.params.chunkIndex),
          parsed.data.totalChunks,
          parsed.data.chunkBase64,
        );
        res.status(200).json(out);
      }),
    );

    app.post(
      '/api/v1/evaluation/batches/:batchId/sheets/:rollNumber/commit',
      asyncRoute(async (req, res) => {
        const parsed = commitChunksSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await svc.commitSheetChunks(
          req.params.batchId!,
          req.params.rollNumber!,
          parsed.data.sequenceNo,
          parsed.data.imageSha256,
          getCorrelationId() ?? 'unknown',
        );
        res.status(out.deduplicated ? 200 : 201).json(out);
      }),
    );

    app.post(
      '/api/v1/evaluation/batches/:batchId/complete',
      asyncRoute(async (req, res) => {
        const out = await svc.completeBatch(req.params.batchId!);
        res.status(200).json(out);
      }),
    );

    app.get(
      '/api/v1/evaluation/sheets',
      asyncRoute(async (req, res) => {
        const centreCode =
          typeof req.query.centreCode === 'string' ? req.query.centreCode : undefined;
        const limit = Number(req.query.limit ?? 100) || 100;
        const items = await svc.listSheets(centreCode, limit);
        res.json({ count: items.length, items });
      }),
    );

    app.get(
      '/api/v1/evaluation/sheets/by-roll/:rollNumber',
      asyncRoute(async (req, res) => {
        const sheet = await svc.getSheetByRoll(req.params.rollNumber!);
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        const isStaffOrTest =
          auth.authenticated &&
          (auth.via === 'test-control' ||
            (auth.via === 'jwt' &&
              (auth.claims.role === 'CONTROLLER' ||
                auth.claims.role === 'EVALUATOR' ||
                auth.claims.role === 'SCANNING_OPERATOR')));
        if (isStaffOrTest) {
          res.json(sheet);
          return;
        }
        res.json({
          id: sheet.id,
          rollNumber: sheet.rollNumber,
          centreCode: sheet.centreCode,
          shiftCode: sheet.shiftCode,
          ingestionStatus: sheet.ingestionStatus,
          dlqRouted: sheet.dlqRouted,
          failureReason: sheet.failureReason,
          retryCount: sheet.retryCount,
          ingestedAt: sheet.ingestedAt,
        });
      }),
    );

    app.get(
      '/api/v1/evaluation/alerts',
      staffAlertAuth,
      asyncRoute(async (req, res) => {
        const acknowledged =
          req.query.acknowledged === 'true'
            ? true
            : req.query.acknowledged === 'false'
              ? false
              : undefined;
        const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
        const items = await svc.listOperatorAlerts(acknowledged, scope);
        res.json({ count: items.length, items });
      }),
    );

    app.post(
      '/api/v1/evaluation/alerts/:alertId/acknowledge',
      staffAlertAuth,
      asyncRoute(async (req, res) => {
        const updated = await svc.acknowledgeOperatorAlert(req.params.alertId!, 'authorised-operator');
        res.json(updated);
      }),
    );

    app.post(
      '/internal/evaluation/batches/:batchId/corrupt-queue-inject',
      ingestInternalAuth,
      asyncRoute(async (req, res) => {
        const parsed = uploadSheetSchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await svc.enqueueCorruptSheetForQueueTest(
          req.params.batchId!,
          parsed.data,
          getCorrelationId() ?? 'unknown',
        );
        res.status(201).json(out);
      }),
    );
  }

  if (deps.scoringService) {
    const scoring = deps.scoringService;
    const evalAuth = requireAuthRoles(['CONTROLLER', 'EVALUATOR'], jwtSecret, deps.testControls);
    const staffOverviewAuth = requireAuthRoles(
      ['CONTROLLER', 'EVALUATOR', 'SCANNING_OPERATOR'],
      jwtSecret,
      deps.testControls,
    );
    const internalAuth = requireTestControlAuth(deps.testControls);

    app.get(
      '/api/v1/evaluation/overview',
      staffOverviewAuth,
      asyncRoute(async (req, res) => {
        const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
        const overview = await scoring.getEvaluationOverview(scope);
        res.json(overview);
      }),
    );

    app.post(
      '/api/v1/evaluation/answer-keys',
      evalAuth,
      asyncRoute(async (req, res) => {
        const parsed = createAnswerKeySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await scoring.createAnswerKey(parsed.data, getCorrelationId() ?? 'unknown');
        res.status(201).json(out);
      }),
    );

    app.post(
      '/api/v1/evaluation/answer-keys/revise',
      evalAuth,
      asyncRoute(async (req, res) => {
        const parsed = reviseAnswerKeySchema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await scoring.reviseAnswerKey(parsed.data, getCorrelationId() ?? 'unknown');
        res.status(201).json(out);
      }),
    );

    app.get(
      '/api/v1/evaluation/answer-keys',
      evalAuth,
      asyncRoute(async (req, res) => {
        const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
        const shiftCode = typeof req.query.shiftCode === 'string' ? req.query.shiftCode : undefined;
        const items = await scoring.listAnswerKeys(scope, shiftCode);
        res.json({ count: items.length, items });
      }),
    );

    app.get(
      '/api/v1/evaluation/scoring-jobs',
      evalAuth,
      asyncRoute(async (req, res) => {
        const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
        const items = await scoring.listScoringJobs(scope);
        res.json({ count: items.length, items });
      }),
    );

    app.get(
      '/api/v1/evaluation/candidate/provisional-key',
      requireAuthRoles(['CANDIDATE', 'CONTROLLER', 'EVALUATOR'], jwtSecret, deps.testControls),
      asyncRoute(async (req, res) => {
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        const claims = auth.authenticated && auth.via === 'jwt' ? auth.claims : undefined;
        const candidateId =
          claims?.role === 'CANDIDATE'
            ? claims.candidateId
            : typeof req.query.candidateId === 'string'
              ? req.query.candidateId
              : claims?.candidateId;
        if (!candidateId) {
          res.status(400).json({ error: 'candidateId is required' });
          return;
        }
        const rollNumber =
          typeof req.query.rollNumber === 'string' && req.query.rollNumber.trim().length > 0
            ? req.query.rollNumber.trim().toUpperCase()
            : undefined;
        let resolvedShiftCode: string | null = null;
        if (rollNumber && deps.rollResolver) {
          const resolvedMap = await deps.rollResolver.resolveRolls([rollNumber]);
          const resolved = resolvedMap.get(rollNumber);
          if (claims?.role === 'CANDIDATE') {
            if (!resolved || resolved.candidateId !== candidateId || resolved.status !== 'ACTIVE') {
              res.status(403).json({ error: 'Forbidden: roll number does not match an active allocation for your account' });
              return;
            }
          }
          resolvedShiftCode = resolved?.shiftCode ?? null;
        }
        const view = await scoring.getCandidateProvisionalKeyView({
          candidateId,
          rollNumber,
          resolvedShiftCode,
        });
        res.json(view);
      }),
    );

    app.get(
      '/api/v1/evaluation/scoring-jobs/:jobId',
      evalAuth,
      asyncRoute(async (req, res) => {
        const job = await scoring.getScoringJob(req.params.jobId!);
        res.json(job);
      }),
    );

    app.post(
      '/api/v1/evaluation/scoring-jobs/:jobId/resume',
      evalAuth,
      asyncRoute(async (req, res) => {
        const out = await scoring.resumeScoringJob(req.params.jobId!, getCorrelationId() ?? 'unknown');
        res.json(out);
      }),
    );

    app.post(
      '/api/v1/evaluation/normalisation/run',
      evalAuth,
      asyncRoute(async (req, res) => {
        const scope = typeof req.body?.scope === 'string' ? req.body.scope : undefined;
        const run = await scoring.runNormalisation(scope, getCorrelationId() ?? 'unknown');
        res.status(201).json(run);
      }),
    );

    app.get(
      '/api/v1/evaluation/normalisation/runs',
      evalAuth,
      asyncRoute(async (req, res) => {
        const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
        const items = await scoring.listNormalisationRuns(scope);
        res.json({ count: items.length, items });
      }),
    );

    app.get(
      '/api/v1/evaluation/admin/merit-preview',
      evalAuth,
      asyncRoute(async (req, res) => {
        const scope = typeof req.query.scope === 'string' ? req.query.scope : undefined;
        const version = req.query.version ? Number(req.query.version) : undefined;
        const preview = await scoring.getAdminMeritPreview(scope, version);
        res.json(preview);
      }),
    );

    app.get(
      '/api/v1/evaluation/admin/sheets/:rollNumber/score-diff',
      evalAuth,
      asyncRoute(async (req, res) => {
        const fromV = req.query.fromVersion ? Number(req.query.fromVersion) : undefined;
        const toV = req.query.toVersion ? Number(req.query.toVersion) : undefined;
        const diff = await scoring.getSheetScoreDiff(req.params.rollNumber!, fromV, toV);
        res.json(diff);
      }),
    );

    const internalServiceAuth = requireInternalServiceAuth({
      internalServiceToken: deps.internalServiceToken,
      testControls: deps.testControls,
      jwtSecret,
    });

    app.get(
      '/internal/evaluation/normalisation-runs/:runId/export',
      internalServiceAuth,
      asyncRoute(async (req, res) => {
        const exported = await scoring.exportNormalisationRunForPublication(req.params.runId!);
        res.json(exported);
      }),
    );
  }

  if (deps.objectionService) {
    const objections = deps.objectionService;
    const objReadAuth = requireAuthRoles(
      ['CANDIDATE', 'CONTROLLER', 'EVALUATOR'],
      jwtSecret,
      deps.testControls,
    );
    const objEvalAuth = requireAuthRoles(['CONTROLLER', 'EVALUATOR'], jwtSecret, deps.testControls);
    const objInternalAuth = requireTestControlAuth(deps.testControls);

    app.post(
      '/api/v1/evaluation/objections',
      objReadAuth,
      asyncRoute(async (req, res) => {
        const schema = z.object({
          answerKeyId: z.string().uuid().optional(),
          scope: z.string().min(1).optional(),
          shiftCode: z.string().min(1).optional(),
          candidateId: z.string().uuid().optional(),
          rollNumber: z.string().min(3),
          questionNo: z.number().int().min(1).max(150),
          proposedAnswer: z.enum(['A', 'B', 'C', 'D']),
          rationale: z.string().min(3).max(2000),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        const claims = auth.authenticated && auth.via === 'jwt' ? auth.claims : undefined;
        const candidateId =
          claims?.role === 'CANDIDATE'
            ? claims.candidateId
            : parsed.data.candidateId ?? claims?.candidateId;
        if (!candidateId) {
          res.status(400).json({ error: 'candidateId is required' });
          return;
        }

        const submitPayload = { ...parsed.data, candidateId };
        if (claims?.role === 'CANDIDATE') {
          const cleanRoll = parsed.data.rollNumber.trim().toUpperCase();
          let resolvedShiftCode: string | null = null;
          if (deps.rollResolver) {
            const resolvedMap = await deps.rollResolver.resolveRolls([cleanRoll]);
            const resolved = resolvedMap.get(cleanRoll);
            if (!resolved || resolved.candidateId !== candidateId || resolved.status !== 'ACTIVE') {
              res.status(403).json({
                error: 'Forbidden: rollNumber is not an active allocation belonging to your account',
              });
              return;
            }
            resolvedShiftCode = resolved.shiftCode;
          }
          if (deps.scoringService) {
            const view = await deps.scoringService.getCandidateProvisionalKeyView({
              candidateId,
              rollNumber: cleanRoll,
              resolvedShiftCode,
            });
            if (!view.provisionalKeyAvailable || !view.examScope || !view.shiftCode) {
              res.status(409).json({ error: view.reason });
              return;
            }
            if (!view.objectionEligible) {
              res.status(409).json({ error: view.reason });
              return;
            }
            if (
              parsed.data.scope &&
              parsed.data.scope.trim().toUpperCase() !== view.examScope
            ) {
              res.status(403).json({
                error: `Objection scope must match your authoritative examination scope (${view.examScope})`,
              });
              return;
            }
            if (
              parsed.data.shiftCode &&
              parsed.data.shiftCode.trim().toUpperCase() !== view.shiftCode
            ) {
              res.status(403).json({
                error: `Objection shift must match your authoritative shift (${view.shiftCode})`,
              });
              return;
            }
            submitPayload.scope = view.examScope;
            submitPayload.shiftCode = view.shiftCode;
            submitPayload.answerKeyId = view.answerKeyId;
          }
        }

        const result = await objections.submitObjection(submitPayload);
        res.status(result.deduplicated ? 200 : 201).json(result);
      }),
    );

    app.get(
      '/api/v1/evaluation/objections',
      objReadAuth,
      asyncRoute(async (req, res) => {
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        const claims = auth.authenticated && auth.via === 'jwt' ? auth.claims : undefined;
        const candidateId =
          claims?.role === 'CANDIDATE'
            ? claims.candidateId
            : typeof req.query.candidateId === 'string'
              ? req.query.candidateId
              : undefined;
        const result = await objections.listObjections({
          scope: typeof req.query.scope === 'string' ? req.query.scope : undefined,
          shiftCode: typeof req.query.shiftCode === 'string' ? req.query.shiftCode : undefined,
          status: typeof req.query.status === 'string' ? req.query.status : undefined,
          candidateId,
          page: req.query.page ? Number(req.query.page) : 1,
          limit: req.query.limit ? Number(req.query.limit) : 25,
        });
        res.json(result);
      }),
    );

    app.post(
      '/api/v1/evaluation/objections/:objectionId/resolve',
      objEvalAuth,
      asyncRoute(async (req, res) => {
        const schema = z.object({
          decision: z.enum(['UPHELD', 'REJECTED']),
          resolutionNote: z.string().min(2).max(1000).default('Evaluated by panel'),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const auth = resolveRequestAuth(req, jwtSecret, deps.testControls);
        const claims = auth.authenticated && auth.via === 'jwt' ? auth.claims : undefined;
        const resolvedBy = claims?.email ?? 'controller@parikshahub.test';
        const result = await objections.resolveObjection({
          objectionId: req.params.objectionId!,
          decision: parsed.data.decision,
          resolutionNote: parsed.data.resolutionNote,
          resolvedBy,
          correlationId: getCorrelationId() ?? 'unknown',
        });
        res.json(result);
      }),
    );

    app.post(
      '/api/v1/evaluation/answer-keys/revise-from-upheld',
      objEvalAuth,
      asyncRoute(async (req, res) => {
        if (!deps.scoringService) {
          res.status(503).json({ error: 'Scoring service unavailable' });
          return;
        }
        const schema = z.object({
          scope: z.string().min(1).default('GLOBAL'),
          shiftCode: z.string().min(1),
          revisionReason: z.string().min(3).max(500).default('Applied upheld answer key objections'),
          chunkSize: z.number().int().positive().max(25000).optional(),
          chunkDelayMs: z.number().int().min(0).max(2000).optional(),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const result = await objections.reviseAnswerKeyFromUpheld({
          ...parsed.data,
          correlationId: getCorrelationId() ?? 'unknown',
          scoringService: deps.scoringService,
        });
        res.status(201).json(result);
      }),
    );

    app.post(
      '/internal/evaluation/objections/bulk',
      objInternalAuth,
      asyncRoute(async (req, res) => {
        const schema = z.object({
          scope: z.string().min(1).default('GLOBAL'),
          shiftCode: z.string().min(1),
          answerKeyId: z.string().uuid(),
          count: z.number().int().positive().max(50000),
          seed: z.number().int().optional(),
          paid: z.boolean().optional(),
        });
        const parsed = schema.safeParse(req.body);
        if (!parsed.success) {
          res.status(400).json({ error: parsed.error.message });
          return;
        }
        const out = await objections.bulkSeedObjections(parsed.data);
        res.status(201).json(out);
      }),
    );
  }

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
