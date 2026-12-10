CREATE TABLE "student_deferment_requests" (
  "id" UUID NOT NULL,
  "institution_id" UUID NOT NULL,
  "student_id" UUID NOT NULL,
  "type" TEXT NOT NULL,
  "requested_session" TEXT NOT NULL,
  "request_key" TEXT,
  "course" TEXT,
  "reason" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "reviewed_by_id" UUID,
  "reviewed_by_name" TEXT,
  "admin_note" TEXT,
  "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "reviewed_at" TIMESTAMP(3),
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "student_deferment_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "student_deferment_requests_institution_id_status_submitted_at_idx"
  ON "student_deferment_requests"("institution_id", "status", "submitted_at");
CREATE INDEX "student_deferment_requests_institution_id_student_id_submitted_at_idx"
  ON "student_deferment_requests"("institution_id", "student_id", "submitted_at");
CREATE UNIQUE INDEX "student_deferment_requests_institution_id_student_id_request_key_key"
  ON "student_deferment_requests"("institution_id", "student_id", "request_key");

ALTER TABLE "student_deferment_requests"
  ADD CONSTRAINT "student_deferment_requests_institution_id_fkey"
  FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "student_deferment_requests"
  ADD CONSTRAINT "student_deferment_requests_student_id_fkey"
  FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
