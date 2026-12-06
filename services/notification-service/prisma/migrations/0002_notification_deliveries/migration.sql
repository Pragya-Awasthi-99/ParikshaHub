CREATE TABLE "notification_deliveries" (
    "id" UUID NOT NULL,
    "candidate_id" UUID NOT NULL,
    "event_type" TEXT NOT NULL,
    "reference_id" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "recipient_phone" TEXT NOT NULL,
    "message_body" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "provider_message_id" TEXT,
    "attempt_count" INTEGER NOT NULL DEFAULT 1,
    "sent_at" TIMESTAMP(3),
    "confirmed_at" TIMESTAMP(3),
    "last_error" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "notification_deliveries_candidate_id_event_type_reference_id_channel_key"
    ON "notification_deliveries"("candidate_id", "event_type", "reference_id", "channel");
CREATE INDEX "notification_deliveries_reference_id_channel_status_idx"
    ON "notification_deliveries"("reference_id", "channel", "status");
CREATE INDEX "notification_deliveries_status_sent_at_idx"
    ON "notification_deliveries"("status", "sent_at");
