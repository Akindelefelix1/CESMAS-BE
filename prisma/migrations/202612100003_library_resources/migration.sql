CREATE TABLE "library_resources" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "programme" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "type" TEXT NOT NULL DEFAULT 'LINK',
    "created_by_id" UUID NOT NULL,
    "created_by_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "library_resources_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "library_resources_institution_id_programme_created_at_idx" ON "library_resources"("institution_id", "programme", "created_at");
CREATE INDEX "library_resources_institution_id_created_at_idx" ON "library_resources"("institution_id", "created_at");
ALTER TABLE "library_resources" ADD CONSTRAINT "library_resources_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
