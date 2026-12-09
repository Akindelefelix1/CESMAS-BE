CREATE TABLE "applicant_accounts" (
  "id" UUID NOT NULL,
  "email" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "password_hash" TEXT NOT NULL,
  "email_verified_at" TIMESTAMP(3) NOT NULL,
  "refresh_hash" TEXT,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "applicant_accounts_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "applicant_account_verifications" (
  "id" UUID NOT NULL,
  "email" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "password_hash" TEXT NOT NULL,
  "code_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "resend_count" INTEGER NOT NULL DEFAULT 0,
  "last_sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "applicant_account_verifications_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "applicant_accounts_email_key" ON "applicant_accounts"("email");
CREATE UNIQUE INDEX "applicant_account_verifications_email_key" ON "applicant_account_verifications"("email");
CREATE INDEX "applicant_account_verifications_expires_at_idx" ON "applicant_account_verifications"("expires_at");
ALTER TABLE "admission_applications" ADD COLUMN "applicant_account_id" UUID;
CREATE INDEX "admission_applications_applicant_account_id_submitted_at_idx" ON "admission_applications"("applicant_account_id", "submitted_at");
ALTER TABLE "admission_applications" ADD CONSTRAINT "admission_applications_applicant_account_id_fkey" FOREIGN KEY ("applicant_account_id") REFERENCES "applicant_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;