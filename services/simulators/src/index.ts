import { createLogger, registerGracefulShutdown } from '@parikshahub/shared';
import { buildSimulatorsApp } from './app';
import { loadConfig } from './config';

async function main() {
  const config = loadConfig();
  const logger = createLogger('simulators', config.LOG_LEVEL);

  const app = buildSimulatorsApp({
    logger,
    departmentWebhookSecret: config.DEPARTMENT_WEBHOOK_SECRET,
    smsRateLimitPerSec: config.SMS_RATE_LIMIT_PER_SEC,
    evaluationUrl: config.EVALUATION_URL,
    examinationUrl: config.EXAMINATION_URL,
    testControls: {
      enableTestControls: config.ENABLE_TEST_CONTROLS,
      testControlToken: config.TEST_CONTROL_TOKEN,
    },
  });

  const server = app.listen(config.PORT, () => {
    logger.info({ port: config.PORT }, 'simulators listening');
  });

  registerGracefulShutdown(logger, async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
}

void main();
