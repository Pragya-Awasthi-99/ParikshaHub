import { baseEnvSchema, parseEnv } from '@parikshahub/shared';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  PORT: z.coerce.number().int().positive().default(4010),
  DEPARTMENT_WEBHOOK_SECRET: z.string().default('dept-hmac-dev-secret-change-me'),
  SMS_RATE_LIMIT_PER_SEC: z.coerce.number().int().positive().default(100),
});

export function loadConfig() {
  return parseEnv(envSchema);
}
