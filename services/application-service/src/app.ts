import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  InjectableClock,
  type Logger,
  type ReadinessCheck,
  type TestControlConfig,
} from '@parikshahub/shared';

export interface ApplicationAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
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
      status: 'foundation-ready',
    });
  });

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
