CREATE TABLE "institution_email_verifications" (
  "id" UUID NOT NULL,
  "institution_id" UUID NOT NULL,
  "contact_email" TEXT NOT NULL,
  "owner_email" TEXT NOT NULL,
  "contact_code_hash" TEXT NOT NULL,
  "owner_code_hash" TEXT NOT NULL,
  "contact_verified_at" TIMESTAMP(3),
  "owner_verified_at" TIMESTAMP(3),
  "expires_at" TIMESTAMP(3) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "resend_count" INTEGER NOT NULL DEFAULT 0,
  "last_sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "institution_email_verifications_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "institution_email_verifications_institution_id_key" ON "institution_email_verifications"("institution_id");
CREATE INDEX "institution_email_verifications_contact_email_owner_email_idx" ON "institution_email_verifications"("contact_email", "owner_email");

ALTER TABLE "institution_email_verifications"
ADD CONSTRAINT "institution_email_verifications_institution_id_fkey"
FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
