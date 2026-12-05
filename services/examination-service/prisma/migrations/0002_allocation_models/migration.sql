-- CreateTable
CREATE TABLE "exam_centres" (
    "id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "district_code" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "exam_centres_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "centre_shifts" (
    "id" UUID NOT NULL,
    "centre_id" UUID NOT NULL,
    "shift_code" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "total_seats" INTEGER NOT NULL,
    "ground_floor_seats" INTEGER NOT NULL,
    "scribe_seats" INTEGER NOT NULL,
    "allocated_count" INTEGER NOT NULL DEFAULT 0,
    "allocated_ground_floor" INTEGER NOT NULL DEFAULT 0,
    "allocated_scribe" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "centre_shifts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "centre_shifts_total_seats_nonneg" CHECK ("total_seats" >= 0),
    CONSTRAINT "centre_shifts_gf_bounds" CHECK ("ground_floor_seats" >= 0 AND "ground_floor_seats" <= "total_seats"),
    CONSTRAINT "centre_shifts_scribe_bounds" CHECK ("scribe_seats" >= 0 AND "scribe_seats" <= "total_seats"),
    CONSTRAINT "centre_shifts_alloc_bounds" CHECK ("allocated_count" >= 0 AND "allocated_count" <= "total_seats"),
    CONSTRAINT "centre_shifts_alloc_gf_bounds" CHECK ("allocated_ground_floor" >= 0 AND "allocated_ground_floor" <= "ground_floor_seats"),
    CONSTRAINT "centre_shifts_alloc_scribe_bounds" CHECK ("allocated_scribe" >= 0 AND "allocated_scribe" <= "scribe_seats")
);

-- CreateTable
CREATE TABLE "eligible_applicants" (
    "application_id" UUID NOT NULL,
    "application_number" TEXT NOT NULL,
    "candidate_id" UUID NOT NULL,
    "district_pref_1" TEXT NOT NULL,
    "district_pref_2" TEXT NOT NULL,
    "district_pref_3" TEXT NOT NULL,
    "requires_ground_floor" BOOLEAN NOT NULL DEFAULT false,
    "requires_scribe" BOOLEAN NOT NULL DEFAULT false,
    "submitted_at" TIMESTAMP(3) NOT NULL,
    "confirmed_at" TIMESTAMP(3) NOT NULL,
    "eligibility_status" TEXT NOT NULL DEFAULT 'ELIGIBLE',
    "unallocated_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "eligible_applicants_pkey" PRIMARY KEY ("application_id")
);

-- CreateTable
CREATE TABLE "allocation_runs" (
    "id" UUID NOT NULL,
    "status" TEXT NOT NULL,
    "total_applicants" INTEGER NOT NULL DEFAULT 0,
    "allocated_count" INTEGER NOT NULL DEFAULT 0,
    "unallocated_count" INTEGER NOT NULL DEFAULT 0,
    "deterministic_hash" TEXT,
    "duration_ms" INTEGER,
    "error_message" TEXT,
    "started_at" TIMESTAMP(3),
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "allocation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "seat_allocations" (
    "id" UUID NOT NULL,
    "allocation_run_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "centre_shift_id" UUID NOT NULL,
    "seat_number" INTEGER NOT NULL,
    "matched_preference" INTEGER NOT NULL,
    "roll_number" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "allocated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seat_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seat_allocations_seat_number_pos" CHECK ("seat_number" >= 1),
    CONSTRAINT "seat_allocations_pref_bounds" CHECK ("matched_preference" IN (1, 2, 3))
);

-- CreateIndex
CREATE UNIQUE INDEX "exam_centres_code_key" ON "exam_centres"("code");
CREATE INDEX "exam_centres_district_code_active_idx" ON "exam_centres"("district_code", "active");
CREATE UNIQUE INDEX "centre_shifts_centre_id_shift_code_key" ON "centre_shifts"("centre_id", "shift_code");
CREATE UNIQUE INDEX "eligible_applicants_application_number_key" ON "eligible_applicants"("application_number");
CREATE UNIQUE INDEX "eligible_applicants_candidate_id_key" ON "eligible_applicants"("candidate_id");
CREATE INDEX "eligible_applicants_submitted_at_application_id_idx" ON "eligible_applicants"("submitted_at", "application_id");
CREATE UNIQUE INDEX "seat_allocations_application_id_key" ON "seat_allocations"("application_id");
CREATE UNIQUE INDEX "seat_allocations_candidate_id_key" ON "seat_allocations"("candidate_id");
CREATE UNIQUE INDEX "seat_allocations_roll_number_key" ON "seat_allocations"("roll_number");
CREATE UNIQUE INDEX "seat_allocations_centre_shift_id_seat_number_key" ON "seat_allocations"("centre_shift_id", "seat_number");
CREATE INDEX "seat_allocations_allocation_run_id_idx" ON "seat_allocations"("allocation_run_id");

-- AddForeignKey
ALTER TABLE "centre_shifts" ADD CONSTRAINT "centre_shifts_centre_id_fkey" FOREIGN KEY ("centre_id") REFERENCES "exam_centres"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seat_allocations" ADD CONSTRAINT "seat_allocations_allocation_run_id_fkey" FOREIGN KEY ("allocation_run_id") REFERENCES "allocation_runs"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seat_allocations" ADD CONSTRAINT "seat_allocations_centre_shift_id_fkey" FOREIGN KEY ("centre_shift_id") REFERENCES "centre_shifts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
