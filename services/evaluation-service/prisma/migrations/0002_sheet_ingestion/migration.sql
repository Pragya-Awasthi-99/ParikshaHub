-- CreateTable
CREATE TABLE "upload_batch_sessions" (
    "id" UUID NOT NULL,
    "hub_code" TEXT NOT NULL,
    "batch_key" TEXT NOT NULL,
    "centre_code" TEXT NOT NULL,
    "shift_code" TEXT NOT NULL,
    "expected_count" INTEGER NOT NULL,
    "duplicate_batch_hits" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL,
    "manifest_sha256" TEXT,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upload_batch_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "upload_batch_sessions_expected_pos" CHECK ("expected_count" >= 1)
);

-- CreateTable
CREATE TABLE "answer_sheets" (
    "id" UUID NOT NULL,
    "batch_session_id" UUID NOT NULL,
    "hub_code" TEXT NOT NULL,
    "roll_number" TEXT NOT NULL,
    "application_id" UUID,
    "candidate_id" UUID,
    "centre_code" TEXT NOT NULL,
    "shift_code" TEXT NOT NULL,
    "sequence_no" INTEGER NOT NULL,
    "image_sha256" TEXT NOT NULL,
    "s3_bucket" TEXT NOT NULL,
    "s3_key" TEXT NOT NULL,
    "byte_size" INTEGER NOT NULL,
    "ingestion_status" TEXT NOT NULL,
    "omr_responses" JSONB,
    "duplicate_upload_count" INTEGER NOT NULL DEFAULT 0,
    "ingested_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "answer_sheets_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "answer_sheets_bytes_pos" CHECK ("byte_size" > 0)
);

-- CreateTable
CREATE TABLE "sheet_upload_records" (
    "id" UUID NOT NULL,
    "batch_session_id" UUID NOT NULL,
    "roll_number" TEXT NOT NULL,
    "sequence_no" INTEGER NOT NULL,
    "image_sha256" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sheet_upload_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sheet_chunk_staging" (
    "id" UUID NOT NULL,
    "batch_session_id" UUID NOT NULL,
    "roll_number" TEXT NOT NULL,
    "chunk_index" INTEGER NOT NULL,
    "total_chunks" INTEGER NOT NULL,
    "chunk_base64" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sheet_chunk_staging_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "sheet_chunk_staging_idx_bounds" CHECK ("chunk_index" >= 0 AND "chunk_index" < "total_chunks")
);

-- CreateIndex
CREATE UNIQUE INDEX "upload_batch_sessions_batch_key_key" ON "upload_batch_sessions"("batch_key");
CREATE INDEX "upload_batch_sessions_manifest_sha256_idx" ON "upload_batch_sessions"("manifest_sha256");
CREATE UNIQUE INDEX "answer_sheets_roll_number_key" ON "answer_sheets"("roll_number");
CREATE UNIQUE INDEX "answer_sheets_s3_key_key" ON "answer_sheets"("s3_key");
CREATE INDEX "answer_sheets_batch_session_id_ingestion_status_idx" ON "answer_sheets"("batch_session_id", "ingestion_status");
CREATE INDEX "answer_sheets_centre_code_shift_code_idx" ON "answer_sheets"("centre_code", "shift_code");
CREATE UNIQUE INDEX "sheet_upload_records_batch_session_id_roll_number_key" ON "sheet_upload_records"("batch_session_id", "roll_number");
CREATE UNIQUE INDEX "sheet_chunk_staging_batch_session_id_roll_number_chunk_index_key" ON "sheet_chunk_staging"("batch_session_id", "roll_number", "chunk_index");

-- AddForeignKey
ALTER TABLE "answer_sheets" ADD CONSTRAINT "answer_sheets_batch_session_id_fkey" FOREIGN KEY ("batch_session_id") REFERENCES "upload_batch_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sheet_upload_records" ADD CONSTRAINT "sheet_upload_records_batch_session_id_fkey" FOREIGN KEY ("batch_session_id") REFERENCES "upload_batch_sessions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
