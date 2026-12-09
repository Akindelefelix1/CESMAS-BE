CREATE TABLE "admission_cycles" (
  "id" UUID NOT NULL,
  "institution_id" UUID NOT NULL,
  "slug" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "academic_session" TEXT NOT NULL,
  "closing_date" DATE NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "programmes" JSONB NOT NULL,
  "study_modes" JSONB NOT NULL,
  "fee_type" TEXT NOT NULL,
  "fee_amount" INTEGER NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'NGN',
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "admission_cycles_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "admission_applications" (
  "id" UUID NOT NULL,
  "institution_id" UUID NOT NULL,
  "cycle_id" UUID NOT NULL,
  "application_number" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "email" TEXT NOT NULL,
  "phone" TEXT NOT NULL,
  "programme" TEXT NOT NULL,
  "study_mode" TEXT NOT NULL,
  "previous_school" TEXT NOT NULL,
  "qualification" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'UNDER_REVIEW',
  "fee_status" TEXT NOT NULL DEFAULT 'NOT_REQUIRED',
  "fee_amount" INTEGER NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'NGN',
  "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "admission_applications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "admission_cycles_slug_key" ON "admission_cycles"("slug");
CREATE INDEX "admission_cycles_institution_id_status_closing_date_idx" ON "admission_cycles"("institution_id", "status", "closing_date");
CREATE UNIQUE INDEX "admission_applications_application_number_key" ON "admission_applications"("application_number");
CREATE UNIQUE INDEX "admission_applications_institution_id_cycle_id_email_key" ON "admission_applications"("institution_id", "cycle_id", "email");
CREATE INDEX "admission_applications_institution_id_submitted_at_idx" ON "admission_applications"("institution_id", "submitted_at");
CREATE INDEX "admission_applications_institution_id_status_idx" ON "admission_applications"("institution_id", "status");

ALTER TABLE "admission_cycles" ADD CONSTRAINT "admission_cycles_institution_id_fkey"
FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admission_applications" ADD CONSTRAINT "admission_applications_institution_id_fkey"
FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admission_applications" ADD CONSTRAINT "admission_applications_cycle_id_fkey"
FOREIGN KEY ("cycle_id") REFERENCES "admission_cycles"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
