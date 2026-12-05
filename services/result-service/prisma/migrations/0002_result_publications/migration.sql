-- CreateTable
CREATE TABLE "result_publication_runs" (
    "id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "normalisation_run_id" UUID NOT NULL,
    "normalisation_version" INTEGER NOT NULL,
    "stage" TEXT NOT NULL,
    "total_candidates" INTEGER NOT NULL,
    "overall_mean" DOUBLE PRECISION NOT NULL,
    "overall_std_dev" DOUBLE PRECISION NOT NULL,
    "status" TEXT NOT NULL,
    "publish_at" TIMESTAMP(3),
    "published_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "result_publication_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "candidate_result_records" (
    "id" UUID NOT NULL,
    "publication_run_id" UUID NOT NULL,
    "scope" TEXT NOT NULL,
    "roll_number" TEXT NOT NULL,
    "application_id" UUID,
    "candidate_id" UUID,
    "candidate_dob" TEXT,
    "shift_code" TEXT NOT NULL,
    "raw_marks" DOUBLE PRECISION NOT NULL,
    "wrong_count" INTEGER NOT NULL,
    "normalised_marks" DOUBLE PRECISION NOT NULL,
    "merit_rank" INTEGER NOT NULL,
    "answer_key_id" UUID NOT NULL,
    "key_version" INTEGER NOT NULL,
    "s3_bucket" TEXT NOT NULL,
    "s3_key" TEXT NOT NULL,
    "image_sha256" TEXT NOT NULL,
    "score_diff" JSONB NOT NULL,

    CONSTRAINT "candidate_result_records_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "result_publication_runs_normalisation_run_id_key" ON "result_publication_runs"("normalisation_run_id");
CREATE INDEX "result_publication_runs_scope_status_normalisation_version_idx" ON "result_publication_runs"("scope", "status", "normalisation_version");
CREATE UNIQUE INDEX "candidate_result_records_publication_run_id_roll_number_key" ON "candidate_result_records"("publication_run_id", "roll_number");
CREATE INDEX "candidate_result_records_scope_roll_number_idx" ON "candidate_result_records"("scope", "roll_number");

-- AddForeignKey
ALTER TABLE "candidate_result_records" ADD CONSTRAINT "candidate_result_records_publication_run_id_fkey" FOREIGN KEY ("publication_run_id") REFERENCES "result_publication_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
