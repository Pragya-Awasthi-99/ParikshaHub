ALTER TABLE "exam_centres"
  ADD COLUMN IF NOT EXISTS "cancelled_at" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "cancellation_reason" TEXT;

ALTER TABLE "admit_card_batch_runs"
  ADD COLUMN IF NOT EXISTS "batch_type" TEXT NOT NULL DEFAULT 'BULK';

ALTER TABLE "admit_cards"
  ADD COLUMN IF NOT EXISTS "photo_key_used" TEXT,
  ADD COLUMN IF NOT EXISTS "photo_sha256" TEXT;

CREATE TABLE IF NOT EXISTS "centre_cancellation_runs" (
  "id" UUID NOT NULL,
  "centre_id" UUID NOT NULL,
  "centre_code" TEXT NOT NULL,
  "reason" TEXT NOT NULL,
  "affected_count" INTEGER NOT NULL DEFAULT 0,
  "reallocated_count" INTEGER NOT NULL DEFAULT 0,
  "unallocated_count" INTEGER NOT NULL DEFAULT 0,
  "reissued_cards_count" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "completed_at" TIMESTAMPTZ NOT NULL,
  CONSTRAINT "centre_cancellation_runs_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "centre_cancellation_runs_centre_id_idx"
  ON "centre_cancellation_runs" ("centre_id");
