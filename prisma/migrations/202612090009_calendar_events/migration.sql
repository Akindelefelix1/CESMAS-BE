CREATE TABLE "calendar_events" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "scope_type" TEXT NOT NULL,
    "scope_name" TEXT NOT NULL,
    "academic_session" TEXT NOT NULL,
    "cohort" TEXT NOT NULL DEFAULT '',
    "start_date" DATE NOT NULL,
    "end_date" DATE NOT NULL,
    "start_time" TEXT NOT NULL DEFAULT '',
    "end_time" TEXT NOT NULL DEFAULT '',
    "all_day" BOOLEAN NOT NULL DEFAULT false,
    "location" TEXT NOT NULL DEFAULT '',
    "description" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'Draft',
    "event_type" TEXT NOT NULL DEFAULT 'Event',
    "course_code" TEXT,
    "created_by_id" UUID NOT NULL,
    "created_by" TEXT NOT NULL,
    "approval_status" TEXT NOT NULL DEFAULT 'Not required',
    "reviewed_by_id" UUID,
    "reviewed_by" TEXT,
    "review_note" TEXT,
    "notify_on_publish" BOOLEAN NOT NULL DEFAULT true,
    "notification_sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "calendar_events_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "announcements" ADD COLUMN "calendar_event_id" UUID;
CREATE UNIQUE INDEX "announcements_calendar_event_id_key" ON "announcements"("calendar_event_id");
CREATE INDEX "calendar_events_institution_id_start_date_end_date_status_idx" ON "calendar_events"("institution_id", "start_date", "end_date", "status");
CREATE INDEX "calendar_events_institution_id_event_type_status_created_by_id_idx" ON "calendar_events"("institution_id", "event_type", "status", "created_by_id");

ALTER TABLE "calendar_events" ADD CONSTRAINT "calendar_events_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "announcements" ADD CONSTRAINT "announcements_calendar_event_id_fkey" FOREIGN KEY ("calendar_event_id") REFERENCES "calendar_events"("id") ON DELETE CASCADE ON UPDATE CASCADE;
