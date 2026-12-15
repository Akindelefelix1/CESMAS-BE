CREATE TABLE "password_reset_challenges" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "account_type" TEXT NOT NULL,
    "account_id" UUID NOT NULL,
    "code_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "last_sent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "password_reset_challenges_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "password_reset_challenges_email_account_type_key" ON "password_reset_challenges"("email", "account_type");
CREATE INDEX "password_reset_challenges_expires_at_idx" ON "password_reset_challenges"("expires_at");
