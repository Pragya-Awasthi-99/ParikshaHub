import {
  attachNotFoundAndErrorHandlers,
  createBaseApp,
  InjectableClock,
  type Logger,
  type ReadinessCheck,
  type TestControlConfig,
} from '@parikshahub/shared';

export interface EvaluationAppDeps {
  logger: Logger;
  readinessChecks: ReadinessCheck[];
  clock: InjectableClock;
  testControls: TestControlConfig;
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
      status: 'foundation-ready',
    });
  });

  attachNotFoundAndErrorHandlers(app, deps.logger);
  return app;
}
