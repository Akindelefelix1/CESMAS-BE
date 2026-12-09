CREATE TABLE "announcements" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "created_by_id" UUID NOT NULL,
    "created_by_name" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "audience" TEXT NOT NULL,
    "department" TEXT,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SENDING',
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "announcements_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "announcement_recipients" (
    "id" UUID NOT NULL,
    "announcement_id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "failure_reason" TEXT,
    "delivered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "announcement_recipients_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "announcements_institution_id_created_at_idx" ON "announcements"("institution_id", "created_at");
CREATE INDEX "announcements_institution_id_created_by_id_idx" ON "announcements"("institution_id", "created_by_id");
CREATE UNIQUE INDEX "announcement_recipients_announcement_id_email_channel_key" ON "announcement_recipients"("announcement_id", "email", "channel");
CREATE INDEX "announcement_recipients_email_channel_status_idx" ON "announcement_recipients"("email", "channel", "status");
CREATE INDEX "announcement_recipients_announcement_id_channel_status_idx" ON "announcement_recipients"("announcement_id", "channel", "status");

ALTER TABLE "announcements" ADD CONSTRAINT "announcements_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "announcement_recipients" ADD CONSTRAINT "announcement_recipients_announcement_id_fkey" FOREIGN KEY ("announcement_id") REFERENCES "announcements"("id") ON DELETE CASCADE ON UPDATE CASCADE;
