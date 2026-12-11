CREATE TABLE "student_profile_change_requests" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "requested_by_id" UUID NOT NULL,
    "changes" JSONB NOT NULL,
    "previous_values" JSONB NOT NULL,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reviewed_by_id" UUID,
    "reviewed_by_name" TEXT,
    "decision_note" TEXT,
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "student_profile_change_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "student_profile_change_requests_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "student_profile_change_requests_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "student_profile_change_requests_institution_id_status_submitted_at_idx" ON "student_profile_change_requests"("institution_id", "status", "submitted_at");
CREATE INDEX "student_profile_change_requests_institution_id_student_id_submitted_at_idx" ON "student_profile_change_requests"("institution_id", "student_id", "submitted_at");
