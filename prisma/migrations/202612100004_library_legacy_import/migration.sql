ALTER TABLE "library_resources" ADD COLUMN "source_id" TEXT;
CREATE UNIQUE INDEX "library_resources_institution_id_source_id_key" ON "library_resources"("institution_id", "source_id");
