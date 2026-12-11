CREATE TABLE "student_deletion_challenges" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "requester_id" UUID NOT NULL,
  "institution_id" UUID NOT NULL,
  "student_numbers" JSONB NOT NULL,
  "code_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMP(3) NOT NULL,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "consumed_at" TIMESTAMP(3),
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "student_deletion_challenges_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "student_deletion_challenges_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "student_deletion_challenges_requester_id_created_at_idx" ON "student_deletion_challenges"("requester_id", "created_at");
CREATE INDEX "student_deletion_challenges_expires_at_idx" ON "student_deletion_challenges"("expires_at");
