CREATE TABLE "counselling_categories" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT NOT NULL,
    "counsellor" TEXT NOT NULL,
    "description" TEXT NOT NULL DEFAULT '',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "counselling_categories_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "counselling_requests" (
    "id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "student_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "preferred_date" DATE NOT NULL,
    "preferred_time" TEXT NOT NULL,
    "details" TEXT NOT NULL DEFAULT '',
    "assigned_to" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "admin_note" TEXT,
    "last_action_by_id" UUID,
    "last_action_by_name" TEXT,
    "submitted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMP(3),
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "counselling_requests_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "counselling_categories_institution_id_name_key_key" ON "counselling_categories"("institution_id", "name_key");
CREATE INDEX "counselling_categories_institution_id_active_name_idx" ON "counselling_categories"("institution_id", "active", "name");
CREATE INDEX "counselling_requests_institution_id_status_submitted_at_idx" ON "counselling_requests"("institution_id", "status", "submitted_at");
CREATE INDEX "counselling_requests_institution_id_student_id_submitted_at_idx" ON "counselling_requests"("institution_id", "student_id", "submitted_at");

ALTER TABLE "counselling_categories" ADD CONSTRAINT "counselling_categories_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "counselling_requests" ADD CONSTRAINT "counselling_requests_institution_id_fkey" FOREIGN KEY ("institution_id") REFERENCES "institutions"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "counselling_requests" ADD CONSTRAINT "counselling_requests_student_id_fkey" FOREIGN KEY ("student_id") REFERENCES "students"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "counselling_requests" ADD CONSTRAINT "counselling_requests_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "counselling_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
