CREATE TABLE "answer_key_objections" (
    "id" UUID NOT NULL,
    "answer_key_id" UUID NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'GLOBAL',
    "shift_code" TEXT NOT NULL,
    "candidate_id" UUID NOT NULL,
    "roll_number" TEXT NOT NULL,
    "question_no" INTEGER NOT NULL,
    "proposed_answer" TEXT NOT NULL,
    "rationale" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PAYMENT_PENDING',
    "payment_status" TEXT NOT NULL DEFAULT 'UNPAID',
    "fee_inr" INTEGER NOT NULL DEFAULT 100,
    "refund_gateway_id" TEXT,
    "refunded_at" TIMESTAMP(3),
    "resolved_by" TEXT,
    "resolution_note" TEXT,
    "resolved_at" TIMESTAMP(3),
    "applied_answer_key_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "answer_key_objections_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "answer_key_objections_fee_chk" CHECK ("fee_inr" = 100),
    CONSTRAINT "answer_key_objections_q_chk" CHECK ("question_no" >= 1 AND "question_no" <= 150)
);

CREATE UNIQUE INDEX "answer_key_objections_answer_key_id_question_no_candidate_id_key"
    ON "answer_key_objections"("answer_key_id", "question_no", "candidate_id");
CREATE INDEX "answer_key_objections_scope_status_idx" ON "answer_key_objections"("scope", "status");
CREATE INDEX "answer_key_objections_candidate_id_created_at_idx" ON "answer_key_objections"("candidate_id", "created_at");

ALTER TABLE "answer_key_objections"
    ADD CONSTRAINT "answer_key_objections_answer_key_id_fkey"
    FOREIGN KEY ("answer_key_id") REFERENCES "answer_keys"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
