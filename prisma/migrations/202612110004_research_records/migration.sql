CREATE TABLE "research_records" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "institution_id" UUID NOT NULL,
  "reference" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'PROJECT',
  "title" TEXT NOT NULL,
  "lead" TEXT NOT NULL,
  "research_area" TEXT NOT NULL,
  "details" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "created_by_id" UUID NOT NULL,
  "created_by_name" TEXT NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "research_records_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "research_records_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "research_records_institution_id_reference_key" ON "research_records"("institution_id", "reference");
CREATE INDEX "research_records_institution_id_kind_updated_at_idx" ON "research_records"("institution_id", "kind", "updated_at");
CREATE INDEX "research_records_institution_id_status_updated_at_idx" ON "research_records"("institution_id", "status", "updated_at");
