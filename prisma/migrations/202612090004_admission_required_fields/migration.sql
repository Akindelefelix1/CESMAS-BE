ALTER TABLE "admission_cycles" ADD COLUMN "required_fields" JSONB NOT NULL DEFAULT '[]'::jsonb;
