ALTER TABLE "admission_applications"
  ADD COLUMN "supporting_document_key" TEXT,
  ADD COLUMN "supporting_document_name" TEXT,
  ADD COLUMN "supporting_document_content_type" TEXT,
  ADD COLUMN "supporting_document_size" INTEGER;
