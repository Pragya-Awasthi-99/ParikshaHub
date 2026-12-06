import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import { createApplicationRuntime } from '@parikshahub/application-service';
import { createEvaluationRuntime } from '@parikshahub/evaluation-service';
import { createExaminationRuntime } from '@parikshahub/examination-service';
import { createNotificationRuntime } from '@parikshahub/notification-service';
import { createResultRuntime } from '@parikshahub/result-service';
import {
  createLogger,
  createRedisClient,
  createS3Client,
  InjectableClock,
  RabbitClient,
  registerGracefulShutdown,
  warnIfInsecureProductionConfig,
} from '@parikshahub/shared';
import { buildSimulatorsApp } from '@parikshahub/simulators';
import { loadCloudConfig } from './config';

async function main() {
  const config = loadCloudConfig();
  const logger = createLogger('parikshahub-cloud-runtime', config.LOG_LEVEL);
  warnIfInsecureProductionConfig(config, logger);

  // One shared Redis, one shared RabbitMQ connection, and one shared S3 client keep
  // connection counts far below free-tier ceilings (CloudAMQP 20 conn, Upstash cmds).
  const redis = createRedisClient(config.REDIS_URL);
  const rabbit = new RabbitClient(config.RABBITMQ_URL, logger);
  const s3 = createS3Client({
    endpoint: config.S3_ENDPOINT,
    region: config.S3_REGION,
    accessKey: config.S3_ACCESS_KEY,
    secretKey: config.S3_SECRET_KEY,
    forcePathStyle: config.S3_FORCE_PATH_STYLE,
  });
  const clock = new InjectableClock(config.CLOCK_MODE, redis);

  await rabbit.connect();

  const [appRt, examRt, evalRt, resultRt, notifyRt] = await Promise.all([
    createApplicationRuntime({
      config: {
        ...config,
        SIMULATORS_URL: config.loopbackUrl,
        PUBLIC_BASE_URL: config.internalPublicBaseUrl,
      },
      logger: logger.child({ module: 'application' }),
      redis,
      rabbit,
      s3,
      clock,
      startRelay: true,
    }),
    createExaminationRuntime({
      config,
      logger: logger.child({ module: 'examination' }),
      redis,
      rabbit,
      s3,
      clock,
      startRelay: true,
    }),
    createEvaluationRuntime({
      config: {
        ...config,
        EXAMINATION_URL: config.loopbackUrl,
      },
      logger: logger.child({ module: 'evaluation' }),
      redis,
      rabbit,
      s3,
      clock,
      startRelay: true,
    }),
    createResultRuntime({
      config: {
        ...config,
        EVALUATION_URL: config.loopbackUrl,
      },
      logger: logger.child({ module: 'result' }),
      redis,
      rabbit,
      clock,
      sweepIntervalMs: config.CLOUD_RESULT_SWEEP_MS,
      startRelay: true,
    }),
    createNotificationRuntime({
      config: {
        ...config,
        SIMULATORS_URL: config.loopbackUrl,
        RESULT_URL: config.loopbackUrl,
        APPLICATION_URL: config.loopbackUrl,
      },
      logger: logger.child({ module: 'notification' }),
      redis,
      rabbit,
      clock,
      fallbackSweepIntervalMs: config.CLOUD_NOTIFY_SWEEP_MS,
      startRelay: true,
    }),
  ]);

  const simulatorsApp = buildSimulatorsApp({
    logger: logger.child({ module: 'simulators' }),
    departmentWebhookSecret: config.DEPARTMENT_WEBHOOK_SECRET,
    smsRateLimitPerSec: config.SMS_RATE_LIMIT_PER_SEC,
    evaluationUrl: config.loopbackUrl,
    examinationUrl: config.loopbackUrl,
    testControls: {
      enableTestControls: config.ENABLE_TEST_CONTROLS,
      testControlToken: config.TEST_CONTROL_TOKEN,
    },
  });

  await Promise.all([
    appRt.startConsumers(),
    examRt.startWorkers(),
    evalRt.startWorkers(),
    resultRt.startConsumers(),
    notifyRt.startWorkers(),
  ]);

  const gateway = express();
  gateway.disable('x-powered-by');
  gateway.set('trust proxy', 1);

  gateway.get('/health', (_req, res) => {
    const mem = process.memoryUsage();
    res.status(200).json({
      status: 'ok',
      service: 'parikshahub-cloud-runtime',
      rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
      timestamp: new Date().toISOString(),
    });
  });

  gateway.get('/ready', async (_req, res) => {
    const allChecks = [
      ...appRt.readinessChecks.filter((c) => c.name.startsWith('postgres:') || c.name.startsWith('s3:')),
      ...examRt.readinessChecks.filter((c) => c.name.startsWith('postgres:') || c.name.startsWith('s3:')),
      ...evalRt.readinessChecks.filter((c) => c.name.startsWith('postgres:') || c.name.startsWith('s3:')),
      ...resultRt.readinessChecks.filter((c) => c.name.startsWith('postgres:')),
      ...notifyRt.readinessChecks.filter((c) => c.name.startsWith('postgres:')),
      ...appRt.readinessChecks.filter((c) => c.name === 'rabbitmq' || c.name === 'redis'),
    ];
    const results = await Promise.all(
      allChecks.map(async (item) => {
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
      service: 'parikshahub-cloud-runtime',
      checks: results,
    });
  });

  // Preserve full request paths while dispatching per-service without 404 overlap
  gateway.use((req, res, next) => {
    const p = req.path;
    if (
      p.startsWith('/api/v1/auth') ||
      p.startsWith('/api/v1/applications') ||
      p.startsWith('/api/v1/candidates') ||
      p.startsWith('/api/v1/payments') ||
      p.startsWith('/api/v1/objections')
    ) {
      appRt.app(req, res, next);
      return;
    }
    if (p.startsWith('/api/v1/examination')) {
      examRt.app(req, res, next);
      return;
    }
    if (p.startsWith('/api/v1/evaluation')) {
      evalRt.app(req, res, next);
      return;
    }
    if (p.startsWith('/api/v1/results')) {
      resultRt.app(req, res, next);
      return;
    }
    if (p.startsWith('/api/v1/notifications')) {
      notifyRt.app(req, res, next);
      return;
    }
    if (p.startsWith('/simulators') || p.startsWith('/internal/faults')) {
      simulatorsApp(req, res, next);
      return;
    }
    if (p.startsWith('/internal/clock')) {
      appRt.app(req, res, next);
      return;
    }
    next();
  });

  const webDistDir = resolve(
    config.WEB_DIST_DIR ?? resolve(__dirname, '../../web/dist'),
  );
  if (existsSync(webDistDir)) {
    gateway.use(express.static(webDistDir, { index: false, maxAge: '1h' }));
    gateway.get('*', (req, res, next) => {
      if (req.path.startsWith('/api/') || req.path.startsWith('/simulators') || req.path.startsWith('/internal/')) {
        next();
        return;
      }
      res.sendFile(resolve(webDistDir, 'index.html'));
    });
  } else {
    logger.warn({ webDistDir }, 'Frontend web dist directory not found; serving API routes only');
  }

  const server = gateway.listen(config.PORT, '0.0.0.0', () => {
    const mem = process.memoryUsage();
    logger.info(
      {
        port: config.PORT,
        address: server.address(),
        rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
        heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
        webDistExists: existsSync(webDistDir),
      },
      'parikshahub-cloud-runtime listening',
    );
  });

  registerGracefulShutdown(logger, async () => {
    await new Promise<void>((resolveClose) => server.close(() => resolveClose()));
    await Promise.all([
      appRt.stop(),
      examRt.stop(),
      evalRt.stop(),
      resultRt.stop(),
      notifyRt.stop(),
    ]);
    await rabbit.close();
    await redis.quit().catch(() => undefined);
  });
}

void main().catch((err) => {
  console.error('Failed starting parikshahub-cloud-runtime:', err);
  process.exit(1);
});
