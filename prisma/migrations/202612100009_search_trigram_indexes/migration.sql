CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX "admission_applications_application_number_trgm_idx" ON "admission_applications" USING GIN ("application_number" gin_trgm_ops);
CREATE INDEX "admission_applications_name_trgm_idx" ON "admission_applications" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "admission_applications_email_trgm_idx" ON "admission_applications" USING GIN ("email" gin_trgm_ops);
CREATE INDEX "admission_applications_programme_trgm_idx" ON "admission_applications" USING GIN ("programme" gin_trgm_ops);

CREATE INDEX "students_name_trgm_idx" ON "students" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "students_student_number_trgm_idx" ON "students" USING GIN ("student_number" gin_trgm_ops);
CREATE INDEX "students_email_trgm_idx" ON "students" USING GIN ("email" gin_trgm_ops);
CREATE INDEX "students_programme_trgm_idx" ON "students" USING GIN ("programme" gin_trgm_ops);

CREATE INDEX "student_deferment_requests_reason_trgm_idx" ON "student_deferment_requests" USING GIN ("reason" gin_trgm_ops);
CREATE INDEX "student_deferment_requests_course_trgm_idx" ON "student_deferment_requests" USING GIN ("course" gin_trgm_ops);
CREATE INDEX "student_deferment_requests_type_trgm_idx" ON "student_deferment_requests" USING GIN ("type" gin_trgm_ops);

CREATE INDEX "library_resources_title_trgm_idx" ON "library_resources" USING GIN ("title" gin_trgm_ops);
CREATE INDEX "library_resources_description_trgm_idx" ON "library_resources" USING GIN ("description" gin_trgm_ops);
CREATE INDEX "library_resources_programme_trgm_idx" ON "library_resources" USING GIN ("programme" gin_trgm_ops);

CREATE INDEX "institution_reports_name_trgm_idx" ON "institution_reports" USING GIN ("name" gin_trgm_ops);
CREATE INDEX "institution_reports_created_by_name_trgm_idx" ON "institution_reports" USING GIN ("created_by_name" gin_trgm_ops);

CREATE INDEX "finance_invoices_invoice_number_trgm_idx" ON "finance_invoices" USING GIN ("invoice_number" gin_trgm_ops);
CREATE INDEX "finance_invoices_purpose_trgm_idx" ON "finance_invoices" USING GIN ("purpose" gin_trgm_ops);

CREATE INDEX "finance_transactions_transaction_reference_trgm_idx" ON "finance_transactions" USING GIN ("transaction_reference" gin_trgm_ops);
CREATE INDEX "finance_transactions_receipt_number_trgm_idx" ON "finance_transactions" USING GIN ("receipt_number" gin_trgm_ops);
CREATE INDEX "finance_transactions_purpose_trgm_idx" ON "finance_transactions" USING GIN ("purpose" gin_trgm_ops);