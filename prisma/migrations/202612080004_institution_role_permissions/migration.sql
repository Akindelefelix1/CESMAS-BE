CREATE TABLE "institution_role_permissions" (
  "id" UUID NOT NULL,
  "institution_id" UUID NOT NULL,
  "role" TEXT NOT NULL,
  "module_path" TEXT NOT NULL,
  "view" BOOLEAN NOT NULL DEFAULT false,
  "create" BOOLEAN NOT NULL DEFAULT false,
  "approve" BOOLEAN NOT NULL DEFAULT false,
  "export" BOOLEAN NOT NULL DEFAULT false,
  "updated_at" TIMESTAMP(3) NOT NULL,
  CONSTRAINT "institution_role_permissions_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "institution_role_permissions_institution_id_role_module_path_key" ON "institution_role_permissions"("institution_id", "role", "module_path");
CREATE INDEX "institution_role_permissions_institution_id_role_idx" ON "institution_role_permissions"("institution_id", "role");
ALTER TABLE "institution_role_permissions" ADD CONSTRAINT "institution_role_permissions_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
