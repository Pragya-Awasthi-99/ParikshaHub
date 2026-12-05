import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  InjectableClock,
  type Logger,
  type ReadinessCheck,
  type TestControlConfig,
} from '@parikshahub/shared';

export interface ResultAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
}

export function buildResultApp(deps: ResultAppDeps) {
  const app = createBaseApp({
    serviceName: 'result-service',
    logger: deps.logger,
    readinessChecks: deps.readinessChecks,
    clock: deps.clock,
    testControls: deps.testControls,
  });

  app.get('/api/v1/results/info', (_req, res) => {
    res.json({
      service: 'result-service',
      domain: 'merit-publication-revisions-read-models',
      status: 'foundation-ready',
    });
  });

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
