# CESMAS API

NestJS REST API foundation for CESMAS, with PostgreSQL via Prisma and Neon.

## Local setup

Requirements: Node.js 20+, npm, and a PostgreSQL/Neon database.

1. Run `neon env pull` to load the linked branch's database and Object Storage credentials into `.env.local`, then set two distinct random JWT secrets (at least 32 characters each) in `.env.local`. Configure all four `ZOHO_MAIL_*` variables for institution verification emails. The API URL must include the Zoho account ID and end in `/messages`; the access token needs the `ZohoMail.messages.CREATE` scope. Zoho access tokens expire after one hour, so configure `ZOHO_MAIL_CLIENT_ID`, `ZOHO_MAIL_CLIENT_SECRET`, `ZOHO_MAIL_REFRESH_TOKEN`, and `ZOHO_MAIL_TOKEN_URL` to enable automatic renewal. To accept paid admissions, also configure `FLW_SECRET_KEY`, a random `FLW_SECRET_HASH` of at least 32 characters, and `FLW_CALLBACK_URL` set to `https://<api-host>/api/v1/admissions/public/payments/callback`; configure that same secret hash in Flutterwave's webhook settings and use `https://<api-host>/api/v1/admissions/public/payments/webhook` as the webhook URL. Alternatively, copy `.env.example` to `.env` and fill in all values.
2. Install dependencies: `npm install`.
3. Generate Prisma client: `npm run prisma:generate`.
4. Apply schema migrations: `npm run prisma:migrate:dev`.
5. Start the API: `npm run start:dev`.

Health check: `GET http://localhost:3000/api/v1/health`.
Integration readiness check: `GET http://localhost:3000/api/v1/health/integrations` verifies Postgres and performs a temporary upload, download, and delete in Neon Object Storage.
Swagger UI: `http://localhost:3000/api/docs`.

## Deploy to Render

Create a Render Web Service from this directory (or use the included `render.yaml`). Configure `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `FRONTEND_ORIGINS`, and all four required `ZOHO_MAIL_*` values in Render environment settings. Configure `ZOHO_MAIL_CLIENT_ID`, `ZOHO_MAIL_CLIENT_SECRET`, `ZOHO_MAIL_REFRESH_TOKEN`, and `ZOHO_MAIL_TOKEN_URL` there as well for automatic renewal. For paid admission cycles, set `FLW_SECRET_KEY`, `FLW_SECRET_HASH`, and `FLW_CALLBACK_URL` in Render, then configure Flutterwave's webhook with the same secret hash and webhook URL above. Set `FRONTEND_ORIGINS` to a comma-separated list of allowed origins. The build generates the Prisma client and compiles NestJS; startup applies committed migrations before starting the service. Never commit `.env` or production secrets.

The basic health route checks that the API process is serving requests. The integration route checks live database connectivity and Object Storage operations.

## Current API surface

Apply new schema changes before deploying the API with `npm run prisma:migrate:deploy`. Applicant account creation also requires the configured Zoho Mail verification service.

### Admissions

- `GET /api/v1/admissions` — returns the signed-in institution's application cycles, submitted applications, and configured academic programmes. Requires Admissions view permission.
- `POST /api/v1/admissions/cycles` — creates a public application link from configured programmes, study modes, deadline, and fee settings. Requires create permission.
- `PATCH /api/v1/admissions/cycles/:cycleId` — activates or closes an application link. Requires create permission.
- `GET /api/v1/admissions/applications/:applicationNumber` — returns an application from the signed-in institution. Requires Admissions view permission.
- `PATCH /api/v1/admissions/applications/:applicationNumber` — updates an application decision. Requires Admissions approve permission and refuses review while a configured fee is pending.
- `GET /api/v1/admissions/public/cycles/:slug` — returns the public form configuration and whether the cycle is accepting applications.
- `POST /api/v1/admissions/public/applicants/register` — creates a pending applicant account with an Argon2 password hash and sends an email verification code.
- `POST /api/v1/admissions/public/applicants/verify` — verifies the six-digit code, creates the account, links earlier applications with the verified email, and returns an applicant session.
- `POST /api/v1/admissions/public/applicants/login` and `/refresh` — issue and rotate applicant sessions. Applicant tokens use a separate guard and refresh hash from institution users.
- `POST /api/v1/admissions/public/applicants/password/forgot` and `/password/reset` — send a short-lived reset code for the applicant tracking account; accepted Student accounts use the institution password reset endpoints.
- `POST /api/v1/admissions/public/applicants/resend-verification` — resends a time-limited code subject to resend and attempt limits.
- `POST /api/v1/admissions/public/cycles/:slug/applications` — requires a verified applicant session, validates and links the application to that account. Duplicate email submissions to the same cycle are rejected.
- `GET /api/v1/admissions/public/applicants/applications` — lists only applications linked to the signed-in applicant account.
- `POST /api/v1/admissions/public/applicants/student-session` — exchanges an accepted applicant's verified session for their institution-scoped Student session.
- `GET /api/v1/admissions/my-application` — returns application history for the authenticated Student's institution and account email.
- `POST /api/v1/admissions/public/applicants/logout` — revokes the applicant refresh token.
- `POST /api/v1/admissions/public/applications/lookup` — retrieves an application when both the high-entropy application reference and matching email are supplied.
- `POST /api/v1/admissions/public/applications/:applicationNumber/payment` — starts or reuses one Flutterwave checkout for a pending application fee; the applicant's email must match.
- `GET /api/v1/admissions/public/applications/:applicationNumber/payment-status` — returns the fee status using the unguessable application reference.
- `GET /api/v1/admissions/public/payments/callback` — Flutterwave return endpoint; verifies the transaction server-side before marking the fee paid.
- `POST /api/v1/admissions/public/payments/webhook` — validates `verif-hash`, then verifies payment details with Flutterwave before updating the application.

Admission cycles and applications are stored in Postgres and isolated by institution. Paid cycles cannot be created until Flutterwave checkout and callback settings are present. Fees stay pending until a verified Flutterwave transaction matches the stored application reference, exact fee amount, and currency. Never mark a fee as paid from a browser redirect alone.

### Students

- `GET /api/v1/students` — returns a tenant-scoped, searchable, filtered, paginated student directory, summary counts, programmes, and effective UI capabilities. Requires Students view permission.
- `GET /api/v1/students/:studentNumber` — returns a saved student profile; Class Tutors are limited to their assigned programmes.

- `POST /api/v1/students` — creates a student with required name, unique institutional email, configured programme, and academic level. Requires create permission.
- Manual student creation also provisions a single-use, seven-day student account setup invitation and emails the student their ID, portal link, and instructions for setting and later resetting their password. Failed email delivery rolls back the new record.
- `PATCH /api/v1/students/:studentNumber` — updates validated profile fields. Requires create permission.
- `DELETE /api/v1/students/:studentNumber` and `DELETE /api/v1/students` — remove one record or up to 100 selected records within the signed-in institution. Bulk deletion is transactional.

Accepting an admission application creates a pending-clearance student record with the applicant's verified email, phone, programme, and entry session. Existing student records with that institutional email are reused. The course-registration migration also backfills previously accepted applications that do not yet have a student record.

### Deferment requests

- `GET /api/v1/deferments?page=1&pageSize=20&search=&status=` returns tenant-scoped, paginated requests and summary counts. Student users see only requests for the student record linked to their signed-in email; authorised reviewers see institution requests.
- `POST /api/v1/deferments` creates an admission, semester, course, or examination deferment request. The API derives the student identity from the signed-in account, validates the requested session and reason, and prevents duplicate pending requests.
- `PATCH /api/v1/deferments/:id/review` records an `Approved` or `Declined` decision and optional administrator note. The decision is tenant-scoped, requires review permission, and can only be recorded once.

### Guidance and counselling

- `GET /api/v1/counselling?page=1` returns active request options and the signed-in student's requests, or paginated institution requests for authorised counselling reviewers. Confidential request details are never returned to unrelated staff.
- `POST /api/v1/counselling/categories` and `PATCH /api/v1/counselling/categories/:id` let counselling reviewers create options and activate or deactivate them. Default options are seeded for each institution when its counselling workspace is first opened.
- `POST /api/v1/counselling/requests` creates a private request using the student linked to the authenticated account, an active option, and a future preferred date/time.
- `PATCH /api/v1/counselling/requests/:id` lets authorised reviewers assign the request and progress it through its valid review statuses. Declines require a student-facing explanation.
- `PATCH /api/v1/counselling/requests/:id/cancel` lets the owning student cancel a request that is still awaiting action.

Counselling categories and requests are stored in tenant-scoped Postgres tables. Student users receive counselling view and request access by default; reviewer access is controlled by the institution's counselling module permissions.

### E-Library

- `GET /api/v1/library?page=1&pageSize=24&search=&programme=` returns tenant-scoped digital resources, institution programmes, catalogue summary counts, and effective create/delete capabilities.
- `POST /api/v1/library` adds an HTTP or HTTPS learning link to an existing institution programme. The creating user is recorded by the API.
- `DELETE /api/v1/library/:id` removes a resource within the signed-in institution and requires library approval permission.

### Reports and analytics

- `GET /api/v1/reports/areas` returns report areas, source availability, and effective capabilities for the signed-in role.
- `GET /api/v1/reports/sessions` returns the institution's configured and recorded academic sessions.
- `GET /api/v1/reports/analytics?area=Enrolment&session=2026%2F2027` returns tenant-scoped live metrics and chart points for connected academic, finance, admissions, results, registration, library, communication, and student-services data.
- `GET /api/v1/reports?page=1&pageSize=20&search=` lists tenant-scoped generated report snapshots.
- `POST /api/v1/reports` generates and saves a report snapshot for an available area and session.
- `GET /api/v1/reports/:id` reads a saved snapshot; `DELETE /api/v1/reports/:id` removes one with report approval permission.

Staff reporting is managed by Cephas HR. Attendance and research reporting are marked unavailable until their records are connected to the CESMAS data source. Apply the `institution_reports` migration before deploying the API.

Library resources are stored in Postgres. Librarians can view, add, and remove resources by default; Research Officers can view and add resources. Institution administrators retain full access.

Deferment requests are stored in Postgres. Admission deferment is available while the student's record is pending clearance; course and examination requests require the requested course or examination name. The committed migration is applied by the Render start command.

### Announcements

- `GET /api/v1/announcements/options` — returns available audiences, academic departments, channel availability, and the current user's create permission.
- `GET /api/v1/announcements` — returns institution announcements for authorized publishers and in-app announcements addressed to the signed-in recipient.
- `POST /api/v1/announcements` — persists an announcement, snapshots its recipients, delivers in-app notices, and sends email using the configured Zoho Mail service. Email channel options are hidden when mail delivery is not configured.
- `POST /api/v1/announcements/:id/retry-failed` — retries failed email recipients for a tenant-scoped announcement.

Announcement records and recipient delivery states are stored in Postgres. Audience resolution is institution-scoped; department notices resolve through the configured academic department/programme structure.

### Course registration

- `GET /api/v1/registration/dashboard?academicSession=2026%2F2027&semester=First%20semester&programme=All%20programmes&level=All%20levels` — returns institution-scoped offerings, enrollment analytics, filters, permissions, and (for Student users) only that student's selections and eligible courses.
- `POST /api/v1/registration/offerings` — creates a course offering for one configured programme, academic level, session, and semester. Course codes may be reused by other programmes or levels, but not within the same programme/level/session/semester.
- `POST /api/v1/registration/selections` — submits a student's course and study-mode selections. The API verifies the signed-in student's record, programme, level, study modes, credit limit, duplicate registrations, and seat capacity in a serializable transaction.
- `GET /api/v1/registration/selections` — returns paginated, tenant-scoped registration rows or a selected course roster. Student users can only retrieve their own rows; Class Tutors are limited to assigned programmes.
- `PATCH /api/v1/registration/selections/:registrationId` — updates a selection review status. Requires Course registration approve permission.

Course offerings and student selections are persisted in Postgres. Course offerings are scoped by programme, academic level, session, and semester. The course-registration migration must be deployed before using these endpoints; the Render start command applies committed migrations.

- `GET /api/v1/health` — process health and timestamp.
- `POST /api/v1/auth/institutions` — create a pending institution and send a verification code to the first administrator's email.
- `POST /api/v1/auth/institutions/verify-email` — verify the administrator's code and activate the institution and account.
- `POST /api/v1/auth/institutions/resend-verification` — resend codes subject to cooldown and attempt limits.
- `POST /api/v1/auth/login` — authenticate an active account.
- `POST /api/v1/auth/password/forgot` and `/password/reset` — send a short-lived reset code and update an institution account password; successful resets revoke existing refresh sessions.
- `/api/docs` — interactive OpenAPI documentation.

Onboarding rejects disposable addresses in both the institution contact and administrator email fields. The administrator's verification code is stored as a keyed hash, expires after 15 minutes, and is protected by attempt and resend limits. DTO validation rejects unknown properties, CORS is restricted to configured origins, and Helmet sets standard security headers. Authorization, broader API rate limiting, observability, and backup policies still need production configuration before handling institutional data.

### Grading and results

- `GET /api/v1/grading/dashboard` returns institution grading schemes, approval stages, programmes, sessions, and role permissions.
- `POST /api/v1/grading/schemes`, `PATCH /api/v1/grading/schemes/:id`, `PATCH /api/v1/grading/schemes/:id/active`, and `DELETE /api/v1/grading/schemes/:id` manage validated grading schemes. Criteria must total 100%, and programme scope must match the institution academic structure.
- `PUT /api/v1/grading/approval-policy` saves the ordered roles required to release results.
- `GET /api/v1/grading/gradebook?offeringId=:id` returns approved course registrations and persisted marks. Student access is restricted to their own approved registrations; lecturers and class tutors are limited to their assigned courses or programmes.
- `GET /api/v1/grading/courses` lists all eligible historical/current gradebook courses, including closed offerings, with student visibility limited to courses with released results.
- `GET /api/v1/grading/transcripts` returns paginated persisted results, with optional `academicSession`, `semester`, and staff-only `status` filters. Student responses include only the signed-in student's fully approved results.
- `PUT /api/v1/grading/gradebook/:studentNumber/:offeringId` saves marks against the active scheme for approved registrations.
- `POST /api/v1/grading/gradebook/:studentNumber/:offeringId/approve` records the next configured approval stage. Students see results only after the final stage.

Grading schemes, approval policies, marks, and approvals are stored in Postgres. Apply the grading migration before deploying the API.

### Student self-service accounts

- Accepting an application provisions the institution-scoped student record transactionally. When linked to a verified applicant account, it also provisions the Student user with the applicant's password hash. Accountless legacy applications receive a time-limited password setup invitation; the Student user is created when the student accepts it.
- POST /api/v1/admissions/public/applicants/student-session exchanges a verified applicant session for a normal Student session only when that applicant has an accepted application. Legacy accepted applicants with verified applicant accounts receive any missing Student user and record on first activation.
- Student credentials use the standard /api/v1/auth/login, refresh, logout, and password reset endpoints. Protected Student services enforce the institution and student identity from the authenticated account.
