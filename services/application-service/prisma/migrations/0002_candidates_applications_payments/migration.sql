-- CreateTable
CREATE TABLE "candidates" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "dob" DATE NOT NULL,
    "category" TEXT NOT NULL,
    "requires_ground_floor" BOOLEAN NOT NULL DEFAULT false,
    "requires_scribe" BOOLEAN NOT NULL DEFAULT false,
    "photo_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "candidates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "applications" (
    "id" UUID NOT NULL,
    "application_number" TEXT NOT NULL,
    "candidate_id" UUID NOT NULL,
    "district_pref_1" TEXT NOT NULL,
    "district_pref_2" TEXT NOT NULL,
    "district_pref_3" TEXT NOT NULL,
    "fee_waiver_eligible" BOOLEAN NOT NULL DEFAULT false,
    "fee_amount_inr" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "payment_mode" TEXT,
    "submitted_at" TIMESTAMP(3) NOT NULL,
    "confirmed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_intents" (
    "id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "merchant_txn_ref" TEXT NOT NULL,
    "amount_inr" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "gateway_txn_id" TEXT,
    "callback_status" TEXT,
    "gateway_query_status" TEXT,
    "reconciliation_note" TEXT,
    "last_error" TEXT,
    "attempt_count" INTEGER NOT NULL DEFAULT 1,
    "captured_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_intents_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_intents_amount_inr_check" CHECK ("amount_inr" = 500)
);

-- CreateTable
CREATE TABLE "payment_callback_logs" (
    "id" UUID NOT NULL,
    "payment_intent_id" UUID NOT NULL,
    "callback_delivery_id" TEXT NOT NULL,
    "gateway_txn_id" TEXT,
    "reported_status" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "received_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_callback_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "candidates_email_key" ON "candidates"("email");
CREATE UNIQUE INDEX "applications_application_number_key" ON "applications"("application_number");
CREATE UNIQUE INDEX "applications_candidate_id_key" ON "applications"("candidate_id");
CREATE UNIQUE INDEX "payment_intents_idempotency_key_key" ON "payment_intents"("idempotency_key");
CREATE UNIQUE INDEX "payment_intents_merchant_txn_ref_key" ON "payment_intents"("merchant_txn_ref");
CREATE UNIQUE INDEX "payment_intents_gateway_txn_id_key" ON "payment_intents"("gateway_txn_id");
CREATE INDEX "payment_intents_application_id_idx" ON "payment_intents"("application_id");
CREATE UNIQUE INDEX "payment_callback_logs_callback_delivery_id_key" ON "payment_callback_logs"("callback_delivery_id");
CREATE INDEX "payment_callback_logs_payment_intent_id_idx" ON "payment_callback_logs"("payment_intent_id");

-- Critical Invariant 1 enforcement: at most ONE active, disputed, or captured payment intent per application.
CREATE UNIQUE INDEX "payment_intents_one_active_or_captured_per_app_idx"
  ON "payment_intents" ("application_id")
  WHERE "status" IN ('INITIATED', 'PENDING_GATEWAY', 'CAPTURED', 'DISPUTED');

-- AddForeignKey
ALTER TABLE "applications" ADD CONSTRAINT "applications_candidate_id_fkey" FOREIGN KEY ("candidate_id") REFERENCES "candidates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_intents" ADD CONSTRAINT "payment_intents_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "applications"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_callback_logs" ADD CONSTRAINT "payment_callback_logs_payment_intent_id_fkey" FOREIGN KEY ("payment_intent_id") REFERENCES "payment_intents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
