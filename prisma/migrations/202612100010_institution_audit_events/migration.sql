CREATE TABLE "institution_audit_events" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "actor_id" UUID,
    "actor_name" TEXT NOT NULL,
    "actor_email" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "target" TEXT NOT NULL,
    "details" JSONB,
    "outcome" TEXT NOT NULL,
    "http_status" INTEGER NOT NULL,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "request_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "institution_audit_events_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "institution_audit_events" ADD CONSTRAINT "institution_audit_events_institution_id_fkey"
    FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE INDEX "institution_audit_events_institution_id_created_at_idx" ON "institution_audit_events"("institution_id", "created_at");
CREATE INDEX "institution_audit_events_institution_id_outcome_created_at_idx" ON "institution_audit_events"("institution_id", "outcome", "created_at");
CREATE INDEX "institution_audit_events_institution_id_actor_email_created_at_idx" ON "institution_audit_events"("institution_id", "actor_email", "created_at");
CREATE INDEX "institution_audit_events_actor_name_trgm_idx" ON "institution_audit_events" USING GIN ("actor_name" gin_trgm_ops);
CREATE INDEX "institution_audit_events_actor_email_trgm_idx" ON "institution_audit_events" USING GIN ("actor_email" gin_trgm_ops);
CREATE INDEX "institution_audit_events_action_trgm_idx" ON "institution_audit_events" USING GIN ("action" gin_trgm_ops);
CREATE INDEX "institution_audit_events_target_trgm_idx" ON "institution_audit_events" USING GIN ("target" gin_trgm_ops);
