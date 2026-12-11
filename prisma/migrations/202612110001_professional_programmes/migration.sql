ALTER TABLE "students" ALTER COLUMN "level" DROP NOT NULL;
ALTER TABLE "course_offerings" ALTER COLUMN "level" DROP NOT NULL;

-- Preserve course-code uniqueness for professional offerings that have no academic level.
CREATE UNIQUE INDEX "course_offerings_professional_course_unique_idx"
ON "course_offerings" ("institution_id", "programme", "academic_session", "semester", "code")
WHERE "level" IS NULL;
