CREATE TABLE "objection_payments" (
    "id" UUID NOT NULL,
    "objection_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "merchant_txn_ref" TEXT NOT NULL,
    "gateway_txn_id" TEXT,
    "amount_inr" INTEGER NOT NULL DEFAULT 100,
    "status" TEXT NOT NULL,
    "paid_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "objection_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "objection_payments_amount_chk" CHECK ("amount_inr" = 100)
);

CREATE TABLE "objection_refunds" (
    "id" UUID NOT NULL,
    "objection_id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "merchant_refund_ref" TEXT NOT NULL,
    "gateway_refund_id" TEXT NOT NULL,
    "amount_inr" INTEGER NOT NULL DEFAULT 100,
    "status" TEXT NOT NULL,
    "refunded_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "objection_refunds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "objection_refunds_amount_chk" CHECK ("amount_inr" = 100)
);

CREATE UNIQUE INDEX "objection_payments_objection_id_key" ON "objection_payments"("objection_id");
CREATE UNIQUE INDEX "objection_payments_idempotency_key_key" ON "objection_payments"("idempotency_key");
CREATE UNIQUE INDEX "objection_payments_merchant_txn_ref_key" ON "objection_payments"("merchant_txn_ref");
CREATE INDEX "objection_payments_candidate_id_created_at_idx" ON "objection_payments"("candidate_id", "created_at");

CREATE UNIQUE INDEX "objection_refunds_objection_id_key" ON "objection_refunds"("objection_id");
CREATE UNIQUE INDEX "objection_refunds_merchant_refund_ref_key" ON "objection_refunds"("merchant_refund_ref");
CREATE UNIQUE INDEX "objection_refunds_gateway_refund_id_key" ON "objection_refunds"("gateway_refund_id");
CREATE INDEX "objection_refunds_candidate_id_created_at_idx" ON "objection_refunds"("candidate_id", "created_at");

ALTER TABLE "objection_payments"
    ADD CONSTRAINT "objection_payments_candidate_id_fkey"
    FOREIGN KEY ("candidate_id") REFERENCES "candidates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "objection_refunds"
    ADD CONSTRAINT "objection_refunds_candidate_id_fkey"
    FOREIGN KEY ("candidate_id") REFERENCES "candidates"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
