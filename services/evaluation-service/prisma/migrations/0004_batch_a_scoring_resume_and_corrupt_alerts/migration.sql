ALTER TABLE "answer_sheets"
  ADD COLUMN IF NOT EXISTS "failure_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "dlq_routed" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "retry_count" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "scoring_jobs"
  ADD COLUMN IF NOT EXISTS "chunk_size" INTEGER NOT NULL DEFAULT 2000,
  ADD COLUMN IF NOT EXISTS "checkpoint_roll" TEXT,
  ADD COLUMN IF NOT EXISTS "resume_count" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "operator_alerts" (
  "id" UUID NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'HIGH',
  "alert_type" TEXT NOT NULL,
  "scope" TEXT NOT NULL DEFAULT 'GLOBAL',
  "centre_code" TEXT,
  "shift_code" TEXT,
  "batch_session_id" UUID,
  "answer_sheet_id" UUID,
  "roll_number" TEXT,
  "message" TEXT NOT NULL,
  "details" JSONB,
  "acknowledged" BOOLEAN NOT NULL DEFAULT false,
  "acknowledged_by" TEXT,
  "acknowledged_at" TIMESTAMPTZ,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT "operator_alerts_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "operator_alerts_acknowledged_created_at_idx"
  ON "operator_alerts" ("acknowledged", "created_at");

CREATE INDEX IF NOT EXISTS "operator_alerts_alert_type_created_at_idx"
  ON "operator_alerts" ("alert_type", "created_at");
