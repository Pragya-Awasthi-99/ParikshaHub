ALTER TABLE "result_publication_runs"
  ADD COLUMN IF NOT EXISTS "expected_candidates" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "answer_key_versions" JSONB,
  ADD COLUMN IF NOT EXISTS "completeness_verified" BOOLEAN NOT NULL DEFAULT true;
