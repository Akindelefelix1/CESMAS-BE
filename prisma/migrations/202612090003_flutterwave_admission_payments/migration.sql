CREATE TABLE "admission_payments" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "application_id" UUID NOT NULL,
    "transaction_reference" TEXT NOT NULL,
    "provider_transaction_id" TEXT,
    "checkout_url" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "currency" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "admission_payments_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "admission_payments_transaction_reference_key" ON "admission_payments"("transaction_reference");
CREATE UNIQUE INDEX "admission_payments_application_id_key" ON "admission_payments"("application_id");
CREATE UNIQUE INDEX "admission_payments_provider_transaction_id_key" ON "admission_payments"("provider_transaction_id");
CREATE INDEX "admission_payments_institution_id_application_id_status_idx" ON "admission_payments"("institution_id", "application_id", "status");

ALTER TABLE "admission_payments" ADD CONSTRAINT "admission_payments_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "admission_payments" ADD CONSTRAINT "admission_payments_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "admission_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
