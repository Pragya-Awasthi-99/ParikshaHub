-- AlterTable
ALTER TABLE "outbox_events" ADD COLUMN "priority" INTEGER NOT NULL DEFAULT 5;

-- AlterTable
ALTER TABLE "eligible_applicants"
  ADD COLUMN "full_name" TEXT,
  ADD COLUMN "dob" TEXT,
  ADD COLUMN "photo_key" TEXT;

-- CreateTable
CREATE TABLE "admit_card_batch_runs" (
    "id" UUID NOT NULL,
    "allocation_run_id" UUID,
    "status" TEXT NOT NULL,
    "total_cards" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admit_card_batch_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admit_cards" (
    "id" UUID NOT NULL,
    "batch_run_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "roll_number" TEXT NOT NULL,
    "card_version" INTEGER NOT NULL DEFAULT 1,
    "qr_token" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "pdf_s3_key" TEXT,
    "pdf_sha256" TEXT,
    "priority" INTEGER NOT NULL DEFAULT 1,
    "issued_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admit_cards_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "admit_cards_card_version_pos" CHECK ("card_version" >= 1)
);

-- CreateIndex
CREATE UNIQUE INDEX "admit_cards_qr_token_key" ON "admit_cards"("qr_token");
CREATE UNIQUE INDEX "admit_cards_application_id_card_version_key" ON "admit_cards"("application_id", "card_version");
CREATE INDEX "admit_cards_batch_run_id_status_idx" ON "admit_cards"("batch_run_id", "status");
CREATE INDEX "admit_cards_candidate_id_idx" ON "admit_cards"("candidate_id");

-- Critical Invariant 8 enforcement: at most ONE active (PENDING or ISSUED) admit card per application.
CREATE UNIQUE INDEX "admit_cards_one_active_per_app_idx"
  ON "admit_cards" ("application_id")
  WHERE "status" IN ('PENDING', 'ISSUED');

-- AddForeignKey
ALTER TABLE "admit_cards" ADD CONSTRAINT "admit_cards_batch_run_id_fkey" FOREIGN KEY ("batch_run_id") REFERENCES "admit_card_batch_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
