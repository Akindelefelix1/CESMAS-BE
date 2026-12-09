CREATE TABLE "finance_invoices" (
  "id" UUID NOT NULL,
  "institution_id" UUID NOT NULL,
  "student_id" UUID NOT NULL,
  "invoice_number" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "amount" DECIMAL(14,2) NOT NULL,
  "paid_amount" DECIMAL(14,2) NOT NULL DEFAULT 0,
  "currency" TEXT NOT NULL DEFAULT 'NGN',
  "academic_session" TEXT,
  "due_date" DATE,
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "created_by_id" UUID NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "finance_invoices_pkey" PRIMARY KEY ("id")
);
CREATE TABLE "finance_transactions" (
  "id" UUID NOT NULL,
  "institution_id" UUID NOT NULL,
  "student_id" UUID,
  "invoice_id" UUID,
  "admission_payment_id" UUID,
  "transaction_reference" TEXT NOT NULL,
  "receipt_number" TEXT,
  "provider_transaction_id" TEXT,
  "provider" TEXT NOT NULL,
  "method" TEXT NOT NULL,
  "purpose" TEXT NOT NULL,
  "amount" DECIMAL(14,2) NOT NULL,
  "currency" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'SUCCESSFUL',
  "academic_session" TEXT,
  "received_at" TIMESTAMP(3),
  "captured_by_id" UUID,
  "notes" TEXT,
  "receipt_data" JSONB,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "finance_transactions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "finance_invoices_institution_id_invoice_number_key" ON "finance_invoices"("institution_id", "invoice_number");
CREATE INDEX "finance_invoices_institution_id_student_id_status_idx" ON "finance_invoices"("institution_id", "student_id", "status");
CREATE UNIQUE INDEX "finance_transactions_transaction_reference_key" ON "finance_transactions"("transaction_reference");
CREATE UNIQUE INDEX "finance_transactions_receipt_number_key" ON "finance_transactions"("receipt_number");
CREATE UNIQUE INDEX "finance_transactions_provider_transaction_id_key" ON "finance_transactions"("provider_transaction_id");
CREATE UNIQUE INDEX "finance_transactions_admission_payment_id_key" ON "finance_transactions"("admission_payment_id");
CREATE INDEX "finance_transactions_institution_id_created_at_idx" ON "finance_transactions"("institution_id", "created_at");
CREATE INDEX "finance_transactions_institution_id_student_id_status_idx" ON "finance_transactions"("institution_id", "student_id", "status");
CREATE INDEX "finance_transactions_institution_id_invoice_id_idx" ON "finance_transactions"("institution_id", "invoice_id");
INSERT INTO "finance_transactions" (
  "id", "institution_id", "student_id", "admission_payment_id", "transaction_reference", "receipt_number",
  "provider_transaction_id", "provider", "method", "purpose", "amount", "currency", "status",
  "academic_session", "received_at", "receipt_data", "created_at", "updated_at"
)
SELECT
  md5(random()::text || clock_timestamp()::text)::uuid,
  p."institution_id",
  s."id",
  p."id",
  p."transaction_reference",
  'RCP-MIG-' || replace(p."id"::text, '-', ''),
  p."provider_transaction_id",
  'FLUTTERWAVE',
  'FLUTTERWAVE',
  'Application fee · ' || a."application_number",
  p."amount"::decimal(14,2),
  p."currency",
  'SUCCESSFUL',
  c."academic_session",
  p."updated_at",
  jsonb_build_object(
    'schemaVersion', 1,
    'receiptNumber', 'RCP-MIG-' || replace(p."id"::text, '-', ''),
    'transactionReference', p."transaction_reference",
    'status', 'SUCCESSFUL',
    'issuedAt', p."updated_at",
    'receivedAt', p."updated_at",
    'timezone', i."timezone",
    'institution', jsonb_build_object(
      'name', coalesce(i."legal_name", i."name"), 'legalName', i."legal_name", 'registrationNumber', i."registration_number",
      'email', i."contact_email", 'phone', i."phone", 'website', i."website",
      'address', concat_ws(', ', i."address_line_1", i."address_line_2", i."city", i."state", i."country")
    ),
    'payer', jsonb_build_object('name', a."name", 'email', a."email", 'phone', a."phone", 'applicationNumber', a."application_number", 'programme', a."programme"),
    'payment', jsonb_build_object(
      'description', concat('Application fee - ', a."application_number"),
      'amount', p."amount",
      'currency', p."currency",
      'method', 'FLUTTERWAVE',
      'provider', 'FLUTTERWAVE',
      'providerReference', p.transaction_reference,
      'providerTransactionId', p.provider_transaction_id,
      'academicSession', c.academic_session,
      'notes', NULL
    ),
    'invoice', null,
    'totals', jsonb_build_object('subtotal', p."amount", 'discount', 0, 'tax', 0, 'fees', 0, 'total', p."amount", 'amountReceived', p."amount", 'balanceDueAfterPayment', 0),
    'capturedBy', 'Flutterwave'
  ),
  p."updated_at",
  CURRENT_TIMESTAMP
FROM "admission_payments" p
JOIN "admission_applications" a ON a."id" = p."application_id"
JOIN "admission_cycles" c ON c."id" = a."cycle_id"
JOIN "institutions" i ON i."id" = p."institution_id"
LEFT JOIN "students" s ON s."institution_id" = p."institution_id" AND lower(s."email") = lower(a."email")
WHERE p."status" = 'PAID'
ON CONFLICT ("admission_payment_id") DO NOTHING;
INSERT INTO "finance_transactions" (
  "id", "institution_id", "admission_payment_id", "transaction_reference", "provider", "method", "purpose",
  "amount", "currency", "status", "academic_session", "created_at", "updated_at"
)
SELECT
  md5(random()::text || clock_timestamp()::text)::uuid,
  p."institution_id",
  p."id",
  p."transaction_reference",
  'FLUTTERWAVE',
  'FLUTTERWAVE',
  'Application fee · ' || a."application_number",
  p."amount"::decimal(14,2),
  p."currency",
  CASE p."status" WHEN 'PENDING' THEN 'PENDING' WHEN 'FAILED' THEN 'FAILED' ELSE 'PENDING' END,
  c."academic_session",
  p."created_at",
  CURRENT_TIMESTAMP
FROM "admission_payments" p
JOIN "admission_applications" a ON a."id" = p."application_id"
JOIN "admission_cycles" c ON c."id" = a."cycle_id"
WHERE p."status" <> 'PAID'
ON CONFLICT ("admission_payment_id") DO NOTHING;
ALTER TABLE "finance_invoices" ADD CONSTRAINT "finance_invoices_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "finance_invoices" ADD CONSTRAINT "finance_invoices_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_invoice_id_fkey" FOREIGN KEY ("invoice_id") REFERENCES "finance_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "finance_transactions" ADD CONSTRAINT "finance_transactions_admission_payment_id_fkey" FOREIGN KEY ("admission_payment_id") REFERENCES "admission_payments"("id") ON DELETE SET NULL ON UPDATE CASCADE;
