# CESMAS API

NestJS REST API foundation for CESMAS, with PostgreSQL via Prisma and Neon.

## Local setup

Requirements: Node.js 20+, npm, and a PostgreSQL/Neon database.

1. Run `neon env pull` to load the linked branch's database and Object Storage credentials into `.env.local`, then set two distinct random JWT secrets (at least 32 characters each) in `.env.local`. Configure all four `ZOHO_MAIL_*` variables for institution verification emails. The API URL must include the Zoho account ID and end in `/messages`; the access token needs the `ZohoMail.messages.CREATE` scope. Zoho access tokens expire after one hour, so configure `ZOHO_MAIL_CLIENT_ID`, `ZOHO_MAIL_CLIENT_SECRET`, `ZOHO_MAIL_REFRESH_TOKEN`, and `ZOHO_MAIL_TOKEN_URL` to enable automatic renewal. Alternatively, copy `.env.example` to `.env` and fill in all values.
2. Install dependencies: `npm install`.
3. Generate Prisma client: `npm run prisma:generate`.
4. Apply schema migrations: `npm run prisma:migrate:dev`.
5. Start the API: `npm run start:dev`.

Health check: `GET http://localhost:3000/api/v1/health`.
Integration readiness check: `GET http://localhost:3000/api/v1/health/integrations` verifies Postgres and performs a temporary upload, download, and delete in Neon Object Storage.
Swagger UI: `http://localhost:3000/api/docs`.

## Deploy to Render

Create a Render Web Service from this directory (or use the included `render.yaml`). Configure `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `FRONTEND_ORIGINS`, and all four required `ZOHO_MAIL_*` values in Render environment settings. Configure `ZOHO_MAIL_CLIENT_ID`, `ZOHO_MAIL_CLIENT_SECRET`, `ZOHO_MAIL_REFRESH_TOKEN`, and `ZOHO_MAIL_TOKEN_URL` there as well for automatic renewal. Set `FRONTEND_ORIGINS` to a comma-separated list of allowed origins. The build generates the Prisma client and compiles NestJS; startup applies committed migrations before starting the service. Never commit `.env` or production secrets.

The basic health route checks that the API process is serving requests. The integration route checks live database connectivity and Object Storage operations.

## Current API surface

### Admissions

- `GET /api/v1/admissions` — returns the signed-in institution's application cycles, submitted applications, and configured academic programmes. Requires Admissions view permission.
- `POST /api/v1/admissions/cycles` — creates a public application link from configured programmes, study modes, deadline, and fee settings. Requires create permission.
- `PATCH /api/v1/admissions/cycles/:cycleId` — activates or closes an application link. Requires create permission.
- `GET /api/v1/admissions/applications/:applicationNumber` — returns an application from the signed-in institution. Requires Admissions view permission.
- `PATCH /api/v1/admissions/applications/:applicationNumber` — updates an application decision. Requires Admissions approve permission and refuses review while a configured fee is pending.
- `GET /api/v1/admissions/public/cycles/:slug` — returns the public form configuration and whether the cycle is accepting applications.
- `POST /api/v1/admissions/public/cycles/:slug/applications` — validates and persists an application submitted through a public link. Duplicate email submissions to the same cycle are rejected.

Admission cycles and applications are stored in Postgres and isolated by institution. Paid cycles can record a fee as pending; a payment provider must be connected before applicants can pay and before those applications can proceed to review.

- `GET /api/v1/health` — process health and timestamp.
- `POST /api/v1/auth/institutions` — create a pending institution and send a verification code to the first administrator's email.
- `POST /api/v1/auth/institutions/verify-email` — verify the administrator's code and activate the institution and account.
- `POST /api/v1/auth/institutions/resend-verification` — resend codes subject to cooldown and attempt limits.
- `POST /api/v1/auth/login` — authenticate an active account.
- `/api/docs` — interactive OpenAPI documentation.

Onboarding rejects disposable addresses in both the institution contact and administrator email fields. The administrator's verification code is stored as a keyed hash, expires after 15 minutes, and is protected by attempt and resend limits. DTO validation rejects unknown properties, CORS is restricted to configured origins, and Helmet sets standard security headers. Authorization, broader API rate limiting, observability, and backup policies still need production configuration before handling institutional data.
