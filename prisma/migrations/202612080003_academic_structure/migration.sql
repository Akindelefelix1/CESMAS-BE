CREATE TABLE "institution_academic_config" (
    "institution_id" UUID NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "institution_academic_config_pkey" PRIMARY KEY ("institution_id"),
    CONSTRAINT "institution_academic_config_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE
);
