import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  InjectableClock,
  type Logger,
  type ReadinessCheck,
  type TestControlConfig,
} from '@parikshahub/shared';

export interface NotificationAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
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
      status: 'foundation-ready',
    });
  });

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
