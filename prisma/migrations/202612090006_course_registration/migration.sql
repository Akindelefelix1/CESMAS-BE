WITH accepted_applications AS (
    SELECT DISTINCT ON (application."institution_id", lower(application."email"))
        application."institution_id",
        application."application_number",
        application."name",
        lower(application."email") AS email,
        application."phone",
        application."programme",
        cycle."academic_session"
    FROM "admission_applications" AS application
    INNER JOIN "admission_cycles" AS cycle ON cycle."id" = application."cycle_id"
    WHERE application."status" = 'ACCEPTED'
    ORDER BY application."institution_id", lower(application."email"), application."updated_at" DESC, application."submitted_at" DESC
)
INSERT INTO "students" (
    "id", "institution_id", "student_number", "name", "email", "phone", "programme", "level", "status", "entry_session", "created_at", "updated_at"
)
SELECT
    gen_random_uuid(), accepted."institution_id",
    'CES/' || to_char(CURRENT_DATE, 'YYYY') || '/' || upper(substr(md5(accepted."application_number"), 1, 20)),
    accepted."name", accepted."email", accepted."phone", accepted."programme", '100 Level', 'PENDING', accepted."academic_session", CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM accepted_applications AS accepted
WHERE NOT EXISTS (
    SELECT 1 FROM "students" AS student
    WHERE student."institution_id" = accepted."institution_id" AND lower(student."email") = accepted."email"
)
ON CONFLICT ("institution_id", "email") DO NOTHING;

CREATE TABLE "course_offerings" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "programme" TEXT NOT NULL,
    "level" TEXT NOT NULL,
    "academic_session" TEXT NOT NULL,
    "semester" TEXT NOT NULL,
    "credits" INTEGER NOT NULL,
    "capacity" INTEGER NOT NULL,
    "lecturer" TEXT NOT NULL,
    "study_modes" JSONB NOT NULL,
    "is_open" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "course_offerings_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "course_registrations" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "offering_id" UUID NOT NULL,
    "study_mode" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'SUBMITTED',
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "course_registrations_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "course_offerings_institution_id_programme_level_academic_se_key"
    ON "course_offerings"("institution_id", "programme", "level", "academic_session", "semester", "code");
CREATE INDEX "course_offerings_institution_id_academic_session_semester_p_idx"
    ON "course_offerings"("institution_id", "academic_session", "semester", "programme", "level", "is_open");
CREATE UNIQUE INDEX "course_registrations_student_id_offering_id_key"
    ON "course_registrations"("student_id", "offering_id");
CREATE INDEX "course_registrations_institution_id_offering_id_status_idx"
    ON "course_registrations"("institution_id", "offering_id", "status");
CREATE INDEX "course_registrations_institution_id_student_id_submitted_at_idx"
    ON "course_registrations"("institution_id", "student_id", "submitted_at");

ALTER TABLE "course_offerings" ADD CONSTRAINT "course_offerings_institution_id_fkey"
    FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "course_registrations" ADD CONSTRAINT "course_registrations_institution_id_fkey"
    FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "course_registrations" ADD CONSTRAINT "course_registrations_student_id_fkey"
    FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "course_registrations" ADD CONSTRAINT "course_registrations_offering_id_fkey"
    FOREIGN KEY ("offering_id") REFERENCES "course_offerings"("id") ON DELETE CASCADE ON UPDATE CASCADE;
