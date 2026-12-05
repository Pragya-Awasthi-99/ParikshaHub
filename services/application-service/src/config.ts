import { baseEnvSchema, parseEnv } from '@parikshahub/shared';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  PORT: z.coerce.number().int().positive().default(4001),
  APP_DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  SIMULATORS_URL: z.string().url().default('http://simulators:4010'),
  PUBLIC_BASE_URL: z.string().url().default('http://application-service:4001'),
  PAYMENT_GATEWAY_TIMEOUT_MS: z.coerce.number().int().positive().default(1500),
});

export function loadConfig() {
  return parseEnv(envSchema);
}
