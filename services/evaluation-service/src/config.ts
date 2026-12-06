import { baseEnvSchema, parseEnv } from '@parikshahub/shared';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  PORT: z.coerce.number().int().positive().default(4003),
  EVAL_DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  S3_ENDPOINT: z.string().min(1),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET_SHEETS: z.string().default('parikshahub-sheets'),
  EXAMINATION_URL: z.string().url().default('http://examination-service:4002'),
  WORKER_PREFETCH: z.coerce.number().int().positive().default(10),
  SCORING_CHUNK_SIZE: z.coerce.number().int().positive().default(2000),
  SCORING_CHUNK_DELAY_MS: z.coerce.number().int().min(0).max(5000).default(0),
});

export function loadConfig() {
  return parseEnv(envSchema);
}
