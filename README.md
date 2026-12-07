# CESMAS API

NestJS REST API foundation for CESMAS, with PostgreSQL via Prisma and Neon.

## Local setup

Requirements: Node.js 20+, npm, and a PostgreSQL/Neon database.

1. Run `neon env pull` to load the linked branch's database and Object Storage credentials into `.env.local`, then set two distinct random JWT secrets (at least 32 characters each) in `.env.local`. Alternatively, copy `.env.example` to `.env` and fill in all values.
2. Install dependencies: `npm install`.
3. Generate Prisma client: `npm run prisma:generate`.
4. Apply schema migrations: `npm run prisma:migrate:dev -- --name initial`.
5. Start the API: `npm run start:dev`.

Health check: `GET http://localhost:3000/api/v1/health`.
Integration readiness check: `GET http://localhost:3000/api/v1/health/integrations` verifies Postgres and performs a temporary upload, download, and delete in Neon Object Storage.
Swagger UI: `http://localhost:3000/api/docs`.

## Deploy to Render

Create a Render Web Service from this directory (or use the included `render.yaml`). Configure `DATABASE_URL`, `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, and `FRONTEND_ORIGINS` in Render environment settings. Set `FRONTEND_ORIGINS` to a comma-separated list of allowed origins. The build generates the Prisma client and compiles NestJS; startup applies committed migrations before starting the service. Never commit `.env` or production secrets.

The basic health route checks that the API process is serving requests. The integration route checks live database connectivity and Object Storage operations.

## Current API surface

- `GET /api/v1/health` — process health and timestamp.
- `/api/docs` — interactive OpenAPI documentation.

DTO validation rejects unknown properties, CORS is restricted to configured origins, and Helmet sets standard security headers. This is a foundation, not yet a production domain API: authentication, authorization, rate limiting, domain endpoints, observability, and backup policies remain to be implemented/configured before handling institutional data.
