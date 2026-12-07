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

- `GET /api/v1/health` — process health and timestamp.
- `POST /api/v1/auth/institutions` — create a pending institution and send a verification code to the first administrator's email.
- `POST /api/v1/auth/institutions/verify-email` — verify the administrator's code and activate the institution and account.
- `POST /api/v1/auth/institutions/resend-verification` — resend codes subject to cooldown and attempt limits.
- `POST /api/v1/auth/login` — authenticate an active account.
- `/api/docs` — interactive OpenAPI documentation.

Onboarding rejects disposable addresses in both the institution contact and administrator email fields. The administrator's verification code is stored as a keyed hash, expires after 15 minutes, and is protected by attempt and resend limits. DTO validation rejects unknown properties, CORS is restricted to configured origins, and Helmet sets standard security headers. Authorization, broader API rate limiting, observability, and backup policies still need production configuration before handling institutional data.
