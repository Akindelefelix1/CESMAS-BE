CREATE TABLE "institution_reports" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "area" TEXT NOT NULL,
    "academic_session" TEXT NOT NULL,
    "snapshot" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'READY',
    "created_by_id" UUID NOT NULL,
    "created_by_name" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "institution_reports_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "institution_reports_institution_id_created_at_idx" ON "institution_reports"("institution_id", "created_at");
CREATE INDEX "institution_reports_institution_id_area_academic_session_idx" ON "institution_reports"("institution_id", "area", "academic_session");
ALTER TABLE "institution_reports" ADD CONSTRAINT "institution_reports_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
