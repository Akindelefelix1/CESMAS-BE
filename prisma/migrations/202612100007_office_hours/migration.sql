CREATE TABLE "office_hour_slots" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "staff_user_id" UUID NOT NULL,
    "course" TEXT NOT NULL DEFAULT '',
    "date" DATE NOT NULL,
    "start_time" TEXT NOT NULL,
    "end_time" TEXT NOT NULL,
    "location" TEXT NOT NULL DEFAULT '',
    "mode" TEXT NOT NULL DEFAULT 'In person',
    "meeting_link" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "office_hour_slots_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "office_hour_bookings" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "slot_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'CONFIRMED',
    "note" TEXT NOT NULL DEFAULT '',
    "booked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMP(3),
    CONSTRAINT "office_hour_bookings_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "office_hour_slots_institution_id_date_status_idx" ON "office_hour_slots"("institution_id", "date", "status");
CREATE INDEX "office_hour_slots_institution_id_staff_user_id_date_idx" ON "office_hour_slots"("institution_id", "staff_user_id", "date");
CREATE INDEX "office_hour_bookings_institution_id_student_id_status_idx" ON "office_hour_bookings"("institution_id", "student_id", "status");
CREATE INDEX "office_hour_bookings_slot_id_status_idx" ON "office_hour_bookings"("slot_id", "status");

ALTER TABLE "office_hour_slots" ADD CONSTRAINT "office_hour_slots_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "office_hour_slots" ADD CONSTRAINT "office_hour_slots_staff_user_id_fkey" FOREIGN KEY ("staff_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "office_hour_bookings" ADD CONSTRAINT "office_hour_bookings_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "office_hour_bookings" ADD CONSTRAINT "office_hour_bookings_slot_id_fkey" FOREIGN KEY ("slot_id") REFERENCES "office_hour_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "office_hour_bookings" ADD CONSTRAINT "office_hour_bookings_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
