import { baseEnvSchema, parseEnv } from '@parikshahub/shared';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  PORT: z.coerce.number().int().positive().default(4005),
  NOTIFY_DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  WORKER_PREFETCH: z.coerce.number().int().positive().default(20),
  SMS_RATE_LIMIT_PER_SEC: z.coerce.number().int().positive().default(100),
  SMS_RECEIPT_WAIT_MS: z.coerce.number().int().min(50).max(60000).default(1200),
  SIMULATORS_URL: z.string().url().default('http://simulators:4010'),
  RESULT_URL: z.string().url().default('http://result-service:4004'),
  APPLICATION_URL: z.string().url().default('http://application-service:4001'),
});

export function loadConfig() {
  return parseEnv(envSchema);
}
