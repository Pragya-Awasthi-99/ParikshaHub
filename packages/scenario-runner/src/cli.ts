import { createSeededPrng, type ScenarioContext, type ScenarioFn } from './runner';
import { runScenario1 } from './scenarios/scenario1';
import { runScenario2 } from './scenarios/scenario2';
import { runScenario3 } from './scenarios/scenario3';
import { runScenario4 } from './scenarios/scenario4';
import { runScenario5 } from './scenarios/scenario5';
import { runScenario7 } from './scenarios/scenario7';
import { runScenario9 } from './scenarios/scenario9';
import { runScenario10 } from './scenarios/scenario10';
import { runScenario11 } from './scenarios/scenario11';
import { runScenario12 } from './scenarios/scenario12';
import { runScenario13 } from './scenarios/scenario13';
import { runScenario16 } from './scenarios/scenario16';
import { runSmokeScenario } from './scenarios/smoke';

const REGISTRY: Record<string, ScenarioFn> = {
  smoke: runSmokeScenario,
  '1': runScenario1,
  'scenario-1': runScenario1,
  '2': runScenario2,
  'scenario-2': runScenario2,
  '3': runScenario3,
  'scenario-3': runScenario3,
  '4': runScenario4,
  'scenario-4': runScenario4,
  '5': runScenario5,
  'scenario-5': runScenario5,
  '7': runScenario7,
  'scenario-7': runScenario7,
  '9': runScenario9,
  'scenario-9': runScenario9,
  '10': runScenario10,
  'scenario-10': runScenario10,
  '11': runScenario11,
  'scenario-11': runScenario11,
  '12': runScenario12,
  'scenario-12': runScenario12,
  '13': runScenario13,
  'scenario-13': runScenario13,
  '16': runScenario16,
  'scenario-16': runScenario16,
};

function parseArgs(argv: string[]) {
  let scenario = 'smoke';
  let seed = 42;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--scenario' && argv[i + 1]) {
      scenario = argv[i + 1]!;
      i += 1;
    } else if (arg === '--seed' && argv[i + 1]) {
      seed = Number(argv[i + 1]) || 42;
      i += 1;
    }
  }
  return { scenario, seed };
}

async function main() {
  const { scenario, seed } = parseArgs(process.argv.slice(2));
  const fn = REGISTRY[scenario];
  if (!fn) {
    console.error(`Unknown scenario "${scenario}". Available: ${Object.keys(REGISTRY).join(', ')}`);
    process.exit(2);
  }

  const ctx: ScenarioContext = {
    seed,
    rand: createSeededPrng(seed),
    correlationId: `scenario-${scenario}-seed-${seed}`,
    testControlToken:
      process.env.TEST_CONTROL_TOKEN ?? 'parikshahub-local-test-token-change-me',
    endpoints: {
      application: process.env.APPLICATION_URL ?? 'http://localhost:4001',
      examination: process.env.EXAMINATION_URL ?? 'http://localhost:4002',
      evaluation: process.env.EVALUATION_URL ?? 'http://localhost:4003',
      result: process.env.RESULT_URL ?? 'http://localhost:4004',
      notification: process.env.NOTIFICATION_URL ?? 'http://localhost:4005',
      simulators: process.env.SIMULATORS_URL ?? 'http://localhost:4010',
    },
  };

  const result = await fn(ctx);
  console.log(JSON.stringify(result, null, 2));
  process.exit(result.passed ? 0 : 1);
}

void main();
