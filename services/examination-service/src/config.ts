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
  S3_BUCKET_PHOTOS: z.string().default('parikshahub-photos'),
  PUBLIC_VERIFY_BASE_URL: z.string().default('http://localhost:8080'),
  WORKER_PREFETCH: z.coerce.number().int().positive().default(5),
  ADMIT_CARD_PROCESSING_DELAY_MS: z.coerce.number().int().min(0).max(5000).default(0),
});

export function loadConfig() {
  return parseEnv(envSchema);
}
