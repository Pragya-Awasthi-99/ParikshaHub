ALTER TABLE "candidates"
ADD COLUMN IF NOT EXISTS "is_pwd" BOOLEAN NOT NULL DEFAULT false;

UPDATE "candidates"
SET "is_pwd" = true
WHERE "category" = 'PWD' AND "is_pwd" = false;
