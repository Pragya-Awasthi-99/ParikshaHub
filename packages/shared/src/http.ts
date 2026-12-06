import cors from 'cors';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import type { Logger } from 'pino';
import {
  InjectableClock,
  requireTestControlAuth,
  type TestControlConfig,
} from './clock';
import { correlationMiddleware, getCorrelationId } from './correlation';
import { createHttpLogger } from './logger';

export interface ReadinessCheck {
  name: string;
  check: () => Promise<boolean>;
}

export interface BaseAppOptions {
  serviceName: string;
  logger: Logger;
  readinessChecks?: ReadinessCheck[];
  clock?: InjectableClock;
  testControls?: TestControlConfig;
}

export function createBaseApp(options: BaseAppOptions): Express {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  app.use(helmet());
  app.use(cors({ origin: true, credentials: true }));
  app.use(express.json({ limit: '2mb' }));
  app.use(correlationMiddleware);
  app.use(createHttpLogger(options.logger));

  app.get('/health', (_req: Request, res: Response) => {
    res.status(200).json({
      status: 'ok',
      service: options.serviceName,
      correlationId: getCorrelationId(),
      timestamp: new Date().toISOString(),
    });
  });

  app.get('/ready', async (_req: Request, res: Response) => {
    const checks = options.readinessChecks ?? [];
    const results = await Promise.all(
      checks.map(async (item) => {
        try {
          const ok = await item.check();
          return { name: item.name, ok };
        } catch {
          return { name: item.name, ok: false };
        }
      }),
    );

    const allOk = results.every((r) => r.ok);
    res.status(allOk ? 200 : 503).json({
      status: allOk ? 'ready' : 'not_ready',
      service: options.serviceName,
      checks: results,
    });
  });

  if (options.clock && options.testControls) {
    const auth = requireTestControlAuth(options.testControls);

    app.get('/internal/clock', auth, async (_req: Request, res: Response) => {
      const now = await options.clock!.now();
      res.json({
        mode: options.clock!.mode(),
        now: now.toISOString(),
      });
    });

    app.post('/internal/clock/set', auth, async (req: Request, res: Response) => {
      const iso = typeof req.body?.now === 'string' ? req.body.now : '';
      const target = new Date(iso);
      if (!iso || Number.isNaN(target.getTime())) {
        res.status(400).json({ error: 'Valid ISO-8601 timestamp required in body.now' });
        return;
      }
      const updated = await options.clock!.setVirtualTime(target);
      res.json({ mode: options.clock!.mode(), now: updated.toISOString() });
    });

    app.post('/internal/clock/reset', auth, async (_req: Request, res: Response) => {
      await options.clock!.resetVirtualTime();
      const now = await options.clock!.now();
      res.json({ mode: options.clock!.mode(), now: now.toISOString() });
    });
  }

  return app;
}

export function attachNotFoundAndErrorHandlers(app: Express, logger: Logger): void {
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: 'Not found', correlationId: getCorrelationId() });
  });

  app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
    logger.error({ err }, 'Unhandled HTTP error');
    res.status(500).json({
      error: 'Internal server error',
      correlationId: getCorrelationId(),
    });
  });
}

export function registerGracefulShutdown(
  logger: Logger,
  onShutdown: () => Promise<void>,
): void {
  let shuttingDown = false;
  const handle = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ signal }, 'Graceful shutdown initiated');
    try {
      await onShutdown();
      logger.info({ signal }, 'Graceful shutdown completed');
      process.exit(0);
    } catch (err) {
      logger.error({ err, signal }, 'Error during graceful shutdown');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void handle('SIGINT'));
  process.on('SIGTERM', () => void handle('SIGTERM'));
}

export const DEFAULT_DEV_JWT_SECRET = 'parikshahub-dev-jwt-secret-change-me';

export function warnIfInsecureProductionConfig(
  config: { NODE_ENV: string; AUTH_JWT_SECRET: string; ENABLE_TEST_CONTROLS: boolean },
  logger: Logger,
): void {
  if (config.NODE_ENV === 'production') {
    if (config.AUTH_JWT_SECRET === DEFAULT_DEV_JWT_SECRET) {
      logger.warn(
        'NODE_ENV=production is running with default AUTH_JWT_SECRET; configure a unique secret before public exposure',
      );
    }
    if (config.ENABLE_TEST_CONTROLS) {
      logger.warn(
        'NODE_ENV=production has ENABLE_TEST_CONTROLS=true; disable test controls for public non-demo deployments',
      );
    }
  }
}
