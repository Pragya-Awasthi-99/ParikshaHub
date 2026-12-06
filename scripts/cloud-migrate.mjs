import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Load optional root .env if present (useful for local non-Docker migration runs)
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

const SERVICES = [
  {
    name: 'application-service',
    urlEnv: 'APP_DATABASE_URL',
    directEnv: 'APP_DIRECT_DATABASE_URL',
  },
  {
    name: 'examination-service',
    urlEnv: 'EXAM_DATABASE_URL',
    directEnv: 'EXAM_DIRECT_DATABASE_URL',
  },
  {
    name: 'evaluation-service',
    urlEnv: 'EVAL_DATABASE_URL',
    directEnv: 'EVAL_DIRECT_DATABASE_URL',
  },
  {
    name: 'result-service',
    urlEnv: 'RESULT_DATABASE_URL',
    directEnv: 'RESULT_DIRECT_DATABASE_URL',
  },
  {
    name: 'notification-service',
    urlEnv: 'NOTIFY_DATABASE_URL',
    directEnv: 'NOTIFY_DIRECT_DATABASE_URL',
  },
];

for (const svc of SERVICES) {
  const migrateUrl = process.env[svc.directEnv] || process.env[svc.urlEnv];
  if (!migrateUrl) {
    console.error(`Missing ${svc.directEnv} and ${svc.urlEnv} for ${svc.name}`);
    process.exit(1);
  }
  console.log(`\n==> Deploying Prisma migrations for ${svc.name}...`);
  const serviceDir = resolve(process.cwd(), 'services', svc.name);
  const childEnv = { ...process.env, [svc.urlEnv]: migrateUrl };
  if (process.platform === 'win32') {
    execFileSync('cmd.exe', ['/d', '/s', '/c', 'pnpm exec prisma migrate deploy'], {
      cwd: serviceDir,
      env: childEnv,
      stdio: 'inherit',
    });
  } else {
    execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
      cwd: serviceDir,
      env: childEnv,
      stdio: 'inherit',
    });
  }
}

console.log('\nAll 5 isolated database schemas migrated successfully.');
