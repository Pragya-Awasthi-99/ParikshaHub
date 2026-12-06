import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createRequire } from 'node:module';

const envFile = resolve(process.cwd(), '.env');
if (existsSync(envFile)) {
  const lines = readFileSync(envFile, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

const require = createRequire(import.meta.url);
const { createLogger } = require('../packages/shared/dist/index.js');
const { prisma: appPrisma } = require('../services/application-service/dist/db.js');
const { AuthService } = require('../services/application-service/dist/auth-service.js');
const { prisma: examPrisma } = require('../services/examination-service/dist/db.js');

async function seed() {
  const logger = createLogger('cloud-seed', process.env.LOG_LEVEL ?? 'info');
  const jwtSecret = process.env.AUTH_JWT_SECRET;
  if (!jwtSecret || jwtSecret.length < 16) {
    throw new Error('AUTH_JWT_SECRET (>= 16 chars) is required before running cloud seed.');
  }

  const authService = new AuthService(appPrisma, logger, jwtSecret);
  await authService.ensureSyntheticDemoAccounts();
  logger.info('Verified/seeded demo portal accounts cleanly (idempotent)');

  const existingCentre = await examPrisma.examCentre.findUnique({
    where: { code: 'D01-CLOUD-01' },
    include: { shifts: true },
  });

  if (!existingCentre) {
    await examPrisma.examCentre.create({
      data: {
        code: 'D01-CLOUD-01',
        name: 'Saptagiri State Central Examination Hall',
        districtCode: 'D01',
        active: true,
        shifts: {
          create: [
            {
              shiftCode: 'SHIFT_1',
              startsAt: new Date('2026-12-20T03:30:00.000Z'),
              totalSeats: 200,
              groundFloorSeats: 40,
              scribeSeats: 10,
            },
            {
              shiftCode: 'SHIFT_2',
              startsAt: new Date('2026-12-20T08:30:00.000Z'),
              totalSeats: 200,
              groundFloorSeats: 40,
              scribeSeats: 10,
            },
          ],
        },
      },
    });
    logger.info('Provisioned starter centre D01-CLOUD-01 (SHIFT_1 & SHIFT_2)');
  } else {
    logger.info('Starter centre D01-CLOUD-01 already present; skipped creation');
  }

  await appPrisma.$disconnect();
  await examPrisma.$disconnect();
}

void seed().catch(async (err) => {
  console.error('Cloud seed failed:', err);
  await appPrisma.$disconnect().catch(() => undefined);
  await examPrisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
