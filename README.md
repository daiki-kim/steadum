# Steadum

Steadum is a personal, mobile-first web app for logging strength training, meals and body composition quickly, and for looking back at how they change over time. It is built for one person or a small allow-listed group, signs in with Google, and keeps working through short network drops (edits are queued and sent when the connection returns). The interface is available in Japanese and English.

## Features

- **Today**: the day's workout, nutrition and meals at a glance.
- **Workouts**: sessions with sets, an exercise catalog with custom exercises, templates, history and per-exercise progress.
- **Meals**: a daily food log, a food catalog with custom foods and servings, saved menus and nutrition targets.
- **Progress**: body composition records, goals, trends and a contribution map of logged days.
- **Settings**: profile and metabolism, language, data export and account deletion.

## Tech stack

- Next.js (App Router) and React, TypeScript, next-intl
- PostgreSQL 17 with Drizzle ORM, zod for validation
- Vitest (unit and integration against a real Postgres) and Playwright (E2E)
- Production: a Docker image (Next.js standalone) behind Caddy, run with Docker Compose; optional Terraform for AWS Lightsail, Route 53 and S3

## Quick start

Prerequisites:

- Node.js 22.23.5 and npm 10.9.9 (see `.nvmrc`)
- Docker with Compose v2 (for the local Postgres)

```sh
npm ci
make up
```

`make up` starts Postgres, creates `.env` from `.env.example` if it is missing, applies the migrations and the seed data, and starts `next dev`. Open `http://localhost:3000`, then press the development login button on `/login`. It signs you in as `STEADUM_ADMIN_EMAIL`, or else the first address in `STEADUM_ALLOWED_EMAILS` (`dev@steadum.local` by default, which is also the admin). The development login only exists in the development server; production builds never show it.

Stop with Ctrl+C, and `make down` to stop Postgres (the data is kept).

## Verify

```sh
make verify
```

`make verify` is the single quality gate: type check, lint, migration check, unit tests, integration tests, E2E tests (production build, then the `next dev` StrictMode suite), the production build, the Terraform checks and shellcheck. It exits non-zero if any step fails.

## Documentation

- [docs/development.md](docs/development.md): local setup, environment, make targets, tests and project layout
- [docs/deployment.md](docs/deployment.md): self-hosting, releases, rollback, backup and restore
- [docs/design/DESIGN.md](docs/design/DESIGN.md): the UI design contract
- [SECURITY.md](SECURITY.md): reporting a vulnerability
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md): third-party assets and their licenses

## License

Copyright (c) 2026 daiki-kim. All rights reserved.

No license is granted: the code is public to read, but no permission to use, copy, modify or distribute it is given.
