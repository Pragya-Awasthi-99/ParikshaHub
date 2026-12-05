import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

export const CORRELATION_HEADER = 'x-correlation-id';

interface CorrelationStore {
  correlationId: string;
}

const storage = new AsyncLocalStorage<CorrelationStore>();

export function getCorrelationId(): string | undefined {
  return storage.getStore()?.correlationId;
}

export function runWithCorrelationId<T>(correlationId: string, fn: () => T): T {
  return storage.run({ correlationId }, fn);
}

export function correlationMiddleware(req: Request, res: Response, next: NextFunction): void {
  const incoming = req.header(CORRELATION_HEADER)?.trim();
  const correlationId = incoming && incoming.length > 0 ? incoming : randomUUID();

  res.setHeader(CORRELATION_HEADER, correlationId);
  (req as Request & { correlationId?: string }).correlationId = correlationId;

  storage.run({ correlationId }, () => {
    next();
  });
}
