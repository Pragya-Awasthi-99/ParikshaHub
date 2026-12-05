import { baseEnvSchema, parseEnv } from '@parikshahub/shared';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  PORT: z.coerce.number().int().positive().default(4004),
  RESULT_DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  EVALUATION_URL: z.string().url().default('http://evaluation-service:4003'),
});

export function loadConfig() {
  return parseEnv(envSchema);
}
