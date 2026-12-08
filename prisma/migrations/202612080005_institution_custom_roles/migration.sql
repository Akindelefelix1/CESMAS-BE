CREATE TABLE "institution_custom_roles" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "institution_custom_roles_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "institution_custom_roles_institution_id_name_key"
ON "institution_custom_roles"("institution_id", "name");

CREATE INDEX "institution_custom_roles_institution_id_idx"
ON "institution_custom_roles"("institution_id");

ALTER TABLE "institution_custom_roles"
ADD CONSTRAINT "institution_custom_roles_institution_id_fkey"
FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
