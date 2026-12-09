CREATE TABLE "students" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "student_number" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "programme" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "outstanding_balance" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "date_of_birth" DATE,
    "gender" TEXT,
    "faculty" TEXT,
    "entry_session" TEXT,
    "gpa" DECIMAL(4,2),
    "completed_credits" INTEGER,
    "adviser" TEXT,
    "adviser_email" TEXT,
    "emergency_contact_name" TEXT,
    "emergency_contact_relationship" TEXT,
    "emergency_contact_phone" TEXT,
    "residence" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "students_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "students_institution_id_student_number_key" ON "students"("institution_id", "student_number");
CREATE UNIQUE INDEX "students_institution_id_email_key" ON "students"("institution_id", "email");
CREATE INDEX "students_institution_id_status_name_idx" ON "students"("institution_id", "status", "name");
CREATE INDEX "students_institution_id_programme_level_idx" ON "students"("institution_id", "programme", "level");

ALTER TABLE "students" ADD CONSTRAINT "students_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
