ALTER TABLE "users"
ALTER COLUMN "login_email_alerts" SET DEFAULT false;

-- Login alerts are opt-in for all existing accounts, including administrators.
UPDATE "users"
SET "login_email_alerts" = false
WHERE "login_email_alerts" = true;
