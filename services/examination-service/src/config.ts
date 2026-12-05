import { baseEnvSchema, parseEnv } from '@parikshahub/shared';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  PORT: z.coerce.number().int().positive().default(4002),
  EXAM_DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  S3_ENDPOINT: z.string().min(1),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET_ADMIT_CARDS: z.string().default('parikshahub-admit-cards'),
  WORKER_PREFETCH: z.coerce.number().int().positive().default(10),
});

export function loadConfig() {
  return parseEnv(envSchema);
}
