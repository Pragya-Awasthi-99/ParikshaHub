import { baseEnvSchema, parseEnv } from '@parikshahub/shared';
import { z } from 'zod';

const envSchema = baseEnvSchema.extend({
  PORT: z.coerce.number().int().positive().default(4001),
  APP_DATABASE_URL: z.string().min(1),
  RABBITMQ_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  S3_ENDPOINT: z.string().min(1).default('http://s3:9000'),
  S3_REGION: z.string().default('us-east-1'),
  S3_ACCESS_KEY: z.string().min(1).default('minioadmin'),
  S3_SECRET_KEY: z.string().min(1).default('minioadmin123'),
  S3_BUCKET_PHOTOS: z.string().default('parikshahub-photos'),
  SIMULATORS_URL: z.string().url().default('http://simulators:4010'),
  PUBLIC_BASE_URL: z.string().url().default('http://application-service:4001'),
  PAYMENT_GATEWAY_TIMEOUT_MS: z.coerce.number().int().positive().default(1500),
});

export function loadConfig() {
  return parseEnv(envSchema);
}
