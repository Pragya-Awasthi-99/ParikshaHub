import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  getCorrelationId,
  InjectableClock,
  type Logger,
  type ReadinessCheck,
  type TestControlConfig,
} from '@parikshahub/shared';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { EvalDomainError, SheetIngestionService } from './ingestion-service';

export interface EvaluationAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
  ingestionService?: SheetIngestionService;
}

const initBatchSchema = z.object({
  hubCode: z.string().min(2).max(32),
  batchKey: z.string().min(3).max(120),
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
      status: 'scenario-7-ready',
    });
  });

  if (deps.ingestionService) {
    const svc = deps.ingestionService;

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
        res.json(sheet);
      }),
    );
  }

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
