import pino, { type Logger } from 'pino';
import pinoHttp from 'pino-http';
import type { Request, RequestHandler } from 'express';
import { getCorrelationId } from './correlation';

export type { Logger };

export function createLogger(serviceName: string, level = process.env.LOG_LEVEL || 'info'): Logger {
  return pino({
    name: serviceName,
    level,
    base: { service: serviceName },
    timestamp: pino.stdTimeFunctions.isoTime,
    mixin() {
      const correlationId = getCorrelationId();
      return correlationId ? { correlationId } : {};
    },
  });
}

export function createHttpLogger(logger: Logger): RequestHandler {
  return pinoHttp({
    logger,
    genReqId: (req: Request) => {
      return (req as Request & { correlationId?: string }).correlationId ?? getCorrelationId() ?? 'unknown';
    },
    customProps: (req: Request) => ({
      correlationId:
        (req as Request & { correlationId?: string }).correlationId ?? getCorrelationId(),
    }),
    autoLogging: {
      ignore: (req) => req.url === '/health',
    },
  });
}
