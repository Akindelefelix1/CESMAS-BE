CREATE TABLE "attendance_sessions" (
  "id" UUID NOT NULL,
  "institution_id" UUID NOT NULL,
  "offering_id" UUID NOT NULL,
  "created_by_id" UUID NOT NULL,
  "class_date" DATE NOT NULL,
  "start_time" TEXT NOT NULL,
  "end_time" TEXT NOT NULL,
  "location" TEXT NOT NULL,
  "study_mode" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
  "fence_latitude" DOUBLE PRECISION,
  "fence_longitude" DOUBLE PRECISION,
  "fence_radius" INTEGER,
  "opened_at" TIMESTAMP(3),
  "closed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "attendance_sessions_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "attendance_marks" (
  "id" UUID NOT NULL,
  "institution_id" UUID NOT NULL,
  "session_id" UUID NOT NULL,
  "student_id" UUID NOT NULL,
  "status" TEXT NOT NULL,
  "marked_by" TEXT NOT NULL,
  "marked_by_id" UUID,
  "marked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "latitude" DOUBLE PRECISION,
  "longitude" DOUBLE PRECISION,
  "accuracy" DOUBLE PRECISION,
  "distance_meters" DOUBLE PRECISION,
  "note" TEXT,
  CONSTRAINT "attendance_marks_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "attendance_marks_session_id_student_id_key" ON "attendance_marks"("session_id", "student_id");
CREATE INDEX "attendance_sessions_institution_id_class_date_status_idx" ON "attendance_sessions"("institution_id", "class_date", "status");
CREATE INDEX "attendance_sessions_offering_id_class_date_idx" ON "attendance_sessions"("offering_id", "class_date");
CREATE INDEX "attendance_marks_institution_id_student_id_marked_at_idx" ON "attendance_marks"("institution_id", "student_id", "marked_at");
CREATE INDEX "attendance_marks_institution_id_session_id_status_idx" ON "attendance_marks"("institution_id", "session_id", "status");

ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_offering_id_fkey" FOREIGN KEY ("offering_id") REFERENCES "course_offerings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attendance_sessions" ADD CONSTRAINT "attendance_sessions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "attendance_marks" ADD CONSTRAINT "attendance_marks_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attendance_marks" ADD CONSTRAINT "attendance_marks_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "attendance_sessions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attendance_marks" ADD CONSTRAINT "attendance_marks_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "attendance_marks" ADD CONSTRAINT "attendance_marks_marked_by_id_fkey" FOREIGN KEY ("marked_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
