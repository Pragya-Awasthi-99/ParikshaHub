ALTER TABLE "admit_cards"
  ADD COLUMN IF NOT EXISTS "centre_code" TEXT,
  ADD COLUMN IF NOT EXISTS "shift_code" TEXT,
  ADD COLUMN IF NOT EXISTS "seat_number" INTEGER;

UPDATE "admit_cards" ac
SET
  "centre_code" = ec."code",
  "shift_code" = cs."shift_code",
  "seat_number" = sa."seat_number"
FROM "seat_allocations" sa
JOIN "centre_shifts" cs ON cs."id" = sa."centre_shift_id"
JOIN "exam_centres" ec ON ec."id" = cs."centre_id"
WHERE ac."application_id" = sa."application_id"
  AND ac."roll_number" = sa."roll_number"
  AND ac."centre_code" IS NULL;

UPDATE "admit_cards" ac
SET
  "centre_code" = COALESCE(
    ac."centre_code",
    (regexp_match(ac."roll_number", '^PH26-(.+)-S([0-9]+)-[0-9]+$'))[1]
  ),
  "shift_code" = COALESCE(
    ac."shift_code",
    'SHIFT_' || (regexp_match(ac."roll_number", '^PH26-(.+)-S([0-9]+)-[0-9]+$'))[2]
  )
WHERE ac."centre_code" IS NULL
  AND ac."roll_number" ~ '^PH26-(.+)-S([0-9]+)-[0-9]+$';
