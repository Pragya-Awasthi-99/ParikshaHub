-- AlterTable
ALTER TABLE "upload_batch_sessions" ADD COLUMN "exam_scope" TEXT NOT NULL DEFAULT 'GLOBAL';

-- AlterTable
ALTER TABLE "answer_sheets"
ADD COLUMN "exam_scope" TEXT NOT NULL DEFAULT 'GLOBAL',
ADD COLUMN "candidate_name" TEXT,
ADD COLUMN "candidate_dob" TEXT;

-- CreateTable
CREATE TABLE "answer_keys" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'GLOBAL',
    "shift_code" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "stage" TEXT NOT NULL,
    "parent_key_id" UUID,
    "revision_reason" TEXT,
    "questions" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "answer_keys_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "answer_keys_version_pos" CHECK ("version" >= 1)
);

-- CreateTable
CREATE TABLE "scoring_jobs" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "shift_code" TEXT NOT NULL,
    "answer_key_id" UUID NOT NULL,
    "key_version" INTEGER NOT NULL,
    "stage" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "total_sheets" INTEGER NOT NULL DEFAULT 0,
    "scored_sheets" INTEGER NOT NULL DEFAULT 0,
    "error_message" TEXT,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "scoring_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sheet_scores" (
    "id" UUID NOT NULL,
    "scoring_job_id" UUID NOT NULL,
    "answer_sheet_id" UUID NOT NULL,
    "answer_key_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "shift_code" TEXT NOT NULL,
    "roll_number" TEXT NOT NULL,
    "application_id" UUID,
    "candidate_id" UUID,
    "candidate_dob" TEXT,
    "key_version" INTEGER NOT NULL,
    "stage" TEXT NOT NULL,
    "correct_count" INTEGER NOT NULL,
    "wrong_count" INTEGER NOT NULL,
    "blank_count" INTEGER NOT NULL,
    "dropped_count" INTEGER NOT NULL,
    "raw_marks" DOUBLE PRECISION NOT NULL,
    "question_breakdown" JSONB NOT NULL,
    "s3_bucket" TEXT NOT NULL,
    "s3_key" TEXT NOT NULL,
    "image_sha256" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sheet_scores_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "normalisation_runs" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "stage" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "total_sheets" INTEGER NOT NULL,
    "overall_mean" DOUBLE PRECISION NOT NULL,
    "overall_std_dev" DOUBLE PRECISION NOT NULL,
    "zero_std_dev_fallback" BOOLEAN NOT NULL DEFAULT false,
    "shift_stats" JSONB NOT NULL,
    "answer_key_versions" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "normalisation_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "normalisation_runs_version_pos" CHECK ("version" >= 1)
);

-- CreateTable
CREATE TABLE "normalised_scores" (
    "id" UUID NOT NULL,
    "normalisation_run_id" UUID NOT NULL,
    "normalisation_version" INTEGER NOT NULL,
    "sheet_score_id" UUID NOT NULL,
    "answer_sheet_id" UUID NOT NULL,
    "answer_key_id" UUID NOT NULL,
    "key_version" INTEGER NOT NULL,
    "scope" TEXT NOT NULL,
    "shift_code" TEXT NOT NULL,
    "roll_number" TEXT NOT NULL,
    "application_id" UUID,
    "candidate_id" UUID,
    "candidate_dob" TEXT,
    "raw_marks" DOUBLE PRECISION NOT NULL,
    "wrong_count" INTEGER NOT NULL,
    "normalised_marks" DOUBLE PRECISION NOT NULL,
    "merit_rank" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "normalised_scores_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "answer_sheets_exam_scope_shift_code_idx" ON "answer_sheets"("exam_scope", "shift_code");
CREATE UNIQUE INDEX "answer_keys_scope_shift_code_version_key" ON "answer_keys"("scope", "shift_code", "version");
CREATE INDEX "answer_keys_scope_shift_code_stage_idx" ON "answer_keys"("scope", "shift_code", "stage");
CREATE UNIQUE INDEX "scoring_jobs_answer_key_id_key" ON "scoring_jobs"("answer_key_id");
CREATE INDEX "scoring_jobs_scope_shift_code_status_idx" ON "scoring_jobs"("scope", "shift_code", "status");
CREATE UNIQUE INDEX "sheet_scores_answer_sheet_id_answer_key_id_key" ON "sheet_scores"("answer_sheet_id", "answer_key_id");
CREATE UNIQUE INDEX "sheet_scores_answer_sheet_id_key_version_key" ON "sheet_scores"("answer_sheet_id", "key_version");
CREATE INDEX "sheet_scores_scope_key_version_shift_code_idx" ON "sheet_scores"("scope", "key_version", "shift_code");
CREATE UNIQUE INDEX "normalisation_runs_scope_version_key" ON "normalisation_runs"("scope", "version");
CREATE UNIQUE INDEX "normalised_scores_normalisation_run_id_answer_sheet_id_key" ON "normalised_scores"("normalisation_run_id", "answer_sheet_id");
CREATE INDEX "normalised_scores_scope_normalisation_version_merit_rank_idx" ON "normalised_scores"("scope", "normalisation_version", "merit_rank");

-- AddForeignKey
ALTER TABLE "scoring_jobs" ADD CONSTRAINT "scoring_jobs_answer_key_id_fkey" FOREIGN KEY ("answer_key_id") REFERENCES "answer_keys"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sheet_scores" ADD CONSTRAINT "sheet_scores_scoring_job_id_fkey" FOREIGN KEY ("scoring_job_id") REFERENCES "scoring_jobs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sheet_scores" ADD CONSTRAINT "sheet_scores_answer_sheet_id_fkey" FOREIGN KEY ("answer_sheet_id") REFERENCES "answer_sheets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sheet_scores" ADD CONSTRAINT "sheet_scores_answer_key_id_fkey" FOREIGN KEY ("answer_key_id") REFERENCES "answer_keys"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "normalised_scores" ADD CONSTRAINT "normalised_scores_normalisation_run_id_fkey" FOREIGN KEY ("normalisation_run_id") REFERENCES "normalisation_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "normalised_scores" ADD CONSTRAINT "normalised_scores_sheet_score_id_fkey" FOREIGN KEY ("sheet_score_id") REFERENCES "sheet_scores"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "normalised_scores" ADD CONSTRAINT "normalised_scores_answer_sheet_id_fkey" FOREIGN KEY ("answer_sheet_id") REFERENCES "answer_sheets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
