CREATE TABLE "grading_schemes" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "academic_session" TEXT NOT NULL,
    "programme" TEXT NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "criteria" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "grading_schemes_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "grading_schemes_institution_id_academic_session_programme_active_idx" ON "grading_schemes"("institution_id", "academic_session", "programme", "active");
ALTER TABLE "grading_schemes" ADD CONSTRAINT "grading_schemes_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "result_approval_policies" (
    "institution_id" UUID NOT NULL,
    "roles" JSONB NOT NULL,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "result_approval_policies_pkey" PRIMARY KEY ("institution_id")
);
ALTER TABLE "result_approval_policies" ADD CONSTRAINT "result_approval_policies_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "course_grade_records" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "offering_id" UUID NOT NULL,
    "scores" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "approval_policy" JSONB NOT NULL,
    "approvals" JSONB NOT NULL,
    "updated_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "course_grade_records_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "course_grade_records_student_id_offering_id_key" ON "course_grade_records"("student_id", "offering_id");
CREATE INDEX "course_grade_records_institution_id_offering_id_status_idx" ON "course_grade_records"("institution_id", "offering_id", "status");
ALTER TABLE "course_grade_records" ADD CONSTRAINT "course_grade_records_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "course_grade_records" ADD CONSTRAINT "course_grade_records_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "course_grade_records" ADD CONSTRAINT "course_grade_records_offering_id_fkey" FOREIGN KEY ("offering_id") REFERENCES "course_offerings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
