ALTER TABLE "counselling_categories"
ADD COLUMN "availability" JSONB NOT NULL DEFAULT '[]'::jsonb;

-- Preserve booking access for existing counselling categories with a clear,
-- editable weekday schedule after deployment (institution local time).
UPDATE "counselling_categories"
SET "availability" = '[
  {"dayOfWeek":1,"startTime":"09:00","endTime":"17:00"},
  {"dayOfWeek":2,"startTime":"09:00","endTime":"17:00"},
  {"dayOfWeek":3,"startTime":"09:00","endTime":"17:00"},
  {"dayOfWeek":4,"startTime":"09:00","endTime":"17:00"},
  {"dayOfWeek":5,"startTime":"09:00","endTime":"17:00"}
]'::jsonb;

ALTER TABLE "counselling_requests"
ADD COLUMN "preferred_end_time" TEXT NOT NULL DEFAULT '';

UPDATE "counselling_requests"
SET "preferred_end_time" = TO_CHAR(TO_TIMESTAMP("preferred_time", 'HH24:MI') + INTERVAL '1 hour', 'HH24:MI')
WHERE "preferred_time" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$';

CREATE INDEX "counselling_requests_booking_lookup_idx"
ON "counselling_requests"("institution_id", "preferred_date", "status", "assigned_to");
