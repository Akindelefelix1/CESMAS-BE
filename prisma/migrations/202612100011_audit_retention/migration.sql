ALTER TABLE "institutions"
ADD COLUMN "audit_retention_days" INTEGER NOT NULL DEFAULT 30;

ALTER TABLE "institutions"
ADD CONSTRAINT "institutions_audit_retention_days_check"
CHECK ("audit_retention_days" BETWEEN 15 AND 90);

DELETE FROM "institution_audit_events"
WHERE "created_at" < NOW() - INTERVAL '30 days';
