import { baseEnvSchema, parseEnv } from '@parikshahub/shared';
import { z } from 'zod';

const cloudEnvSchema = baseEnvSchema.extend({
  PORT: z.coerce.number().int().positive().default(10000),
  APP_DATABASE_URL: z.string().min(1),
  EXAM_DATABASE_URL: z.string().min(1),
  EVAL_DATABASE_URL: z.string().min(1),
  RESULT_DATABASE_URL: z.string().min(1),
  NOTIFY_DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  S3_ENDPOINT: z.string().min(1),
  S3_REGION: z.string().default('ap-south-1'),
  S3_ACCESS_KEY: z.string().min(1),
  S3_SECRET_KEY: z.string().min(1),
  S3_BUCKET_PHOTOS: z.string().default('parikshahub-photos'),
  S3_BUCKET_ADMIT_CARDS: z.string().default('parikshahub-admit-cards'),
  S3_BUCKET_SHEETS: z.string().default('parikshahub-sheets'),
  PUBLIC_BASE_URL: z.string().optional(),
  PUBLIC_VERIFY_BASE_URL: z.string().default('http://localhost:10000'),
  DEPARTMENT_WEBHOOK_SECRET: z.string().default('dept-hmac-dev-secret-change-me'),
  PAYMENT_GATEWAY_TIMEOUT_MS: z.coerce.number().int().positive().default(2000),
  WORKER_PREFETCH: z.coerce.number().int().positive().default(3),
  ADMIT_CARD_PROCESSING_DELAY_MS: z.coerce.number().int().min(0).max(5000).default(0),
  SCORING_CHUNK_SIZE: z.coerce.number().int().positive().default(1000),
  SCORING_CHUNK_DELAY_MS: z.coerce.number().int().min(0).max(5000).default(0),
  SMS_RATE_LIMIT_PER_SEC: z.coerce.number().int().positive().default(20),
  SMS_RECEIPT_WAIT_MS: z.coerce.number().int().min(50).max(60000).default(1200),
  OUTBOX_POLL_INTERVAL_MS: z.coerce.number().int().min(100).max(60000).default(2000),
  OUTBOX_IDLE_BACKOFF_MAX_MS: z.coerce.number().int().min(0).max(120000).default(10000),
  CLOUD_NOTIFY_SWEEP_MS: z.coerce.number().int().min(1000).max(60000).default(5000),
  CLOUD_RESULT_SWEEP_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  WEB_DIST_DIR: z.string().optional(),
});

export function loadCloudConfig() {
  const cfg = parseEnv(cloudEnvSchema);
  const loopbackUrl = `http://127.0.0.1:${cfg.PORT}`;
  return {
    ...cfg,
    loopbackUrl,
    internalPublicBaseUrl: cfg.PUBLIC_BASE_URL ?? loopbackUrl,
  };
}
