CREATE TABLE "institution_system_role_definitions" (
  "id" UUID NOT NULL,
  "institution_id" UUID NOT NULL,
  "role_key" TEXT NOT NULL,
  "display_name" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "institution_system_role_definitions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "institution_system_role_definitions_institution_id_role_key_key" ON "institution_system_role_definitions"("institution_id", "role_key");
CREATE UNIQUE INDEX "institution_system_role_definitions_institution_id_display_name_key" ON "institution_system_role_definitions"("institution_id", "display_name");
ALTER TABLE "institution_system_role_definitions" ADD CONSTRAINT "institution_system_role_definitions_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;