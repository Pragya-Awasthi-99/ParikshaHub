import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  InjectableClock,
  type Logger,
  type ReadinessCheck,
  type TestControlConfig,
} from '@parikshahub/shared';

export interface ExaminationAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
}

export function buildExaminationApp(deps: ExaminationAppDeps) {
  const app = createBaseApp({
    serviceName: 'examination-service',
    logger: deps.logger,
    readinessChecks: deps.readinessChecks,
    clock: deps.clock,
    testControls: deps.testControls,
  });

  app.get('/api/v1/examination/info', (_req, res) => {
    res.json({
      service: 'examination-service',
      domain: 'centres-allocation-attendance-admit-cards',
      status: 'foundation-ready',
    });
  });

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
