# Development

How to run Steadum locally, test it and find your way around the code. For running it in production, see [deployment.md](deployment.md).

## Prerequisites

- Node.js 22.23.5 and npm 10.9.9 (`.nvmrc`, `package.json` `engines`)
- Docker with Compose v2: the local Postgres 17, and the production-like checks
- For `make infra-check`: the `terraform` CLI
- For `make release-rehearsal` and the restore check: `jq`, `openssl` and `sha256sum` (on macOS, `brew install coreutils`)

## Start the app

```sh
npm ci
make up
```

`make up` does the following, in order:

1. Reinstalls dependencies with `npm ci` if `package-lock.json` changed since the last install.
2. Starts Postgres (compose project `steadum`, `127.0.0.1:5432`). Every checkout and worktree shares this one container.
3. Copies `.env.example` to `.env` if `.env` does not exist.
4. Applies the migrations and the seed data to the development database. Both are idempotent.
5. Starts `next dev` on `http://localhost:3000`.

Stop the server with Ctrl+C. `make down` stops Postgres and keeps its volume. To reset the development database, run `docker compose -f compose.yaml down -v`, then `make up` again.

The migrations were squashed into one `db/migrations/0000_init.sql` before the first production start. A development database migrated before that is refused with `was migrated with the migrations squashed into 0000_init`; it cannot be migrated forward. Recreate only that database (other worktrees' test databases on the same Postgres are kept), then start again:

```sh
docker compose -f compose.yaml exec -T db sh -c 'dropdb -U steadum --force steadum && createdb -U steadum steadum'
make up
```

`next dev` may rewrite `next-env.d.ts`. It is generated and git-ignored; do not commit it.

## Environment

`.env` is local only and never committed. The defaults in `.env.example` work as they are.

| Variable | Purpose |
| --- | --- |
| `DATABASE_URL` | The development database (`steadum` on the local Postgres) |
| `DATABASE_ADMIN_URL` | Used by the tests to create and drop a database per run |
| `RELEASE` | Reported by `GET /api/v1/version` as `release`; `local` when unset |
| `RELEASE_TAG` | Reported by `GET /api/v1/version` as `tag` when it is `vX.Y.Z`, otherwise `null`. Baked into images built by the release workflow ([deployment.md](deployment.md#tagged-releases-github-actions)) |
| `DEV_LOGIN` | `1` enables the development login (development server only) |
| `STEADUM_ALLOWED_EMAILS` | Comma-separated addresses allowed to sign in, compared case-insensitively: the allowlist's first entries (each is added to the database allowlist when it signs in). No admin rights. Without `STEADUM_ADMIN_EMAIL`, the first one is the development login's account |
| `STEADUM_ADMIN_EMAIL` | The one admin address (exactly one; more is refused). It may sign in, issue and revoke invites and read the allowlist in the admin console (`/admin`, linked from the admin's top bar and sidebar) or through `/api/v1/admin/*`, and is the development login's account. Add it to an existing `.env` by hand (`dev@steadum.local`) |
| `GOOGLE_CLIENT_ID` | An OAuth client ID, to try the real Google sign-in locally. Empty hides the Google button |
| `SESSION_SECRET` | Optional outside production; a fixed development value is used when unset |
| `STEADUM_CONTACT_EMAIL` | Optional: the contact address that `/privacy` and `/terms` show. Empty keeps the generic contact sentence; a set but invalid value is ignored the same way, with one warning at server start naming the variable (never its value). E2E sets a synthetic value on its main server only. The effective date is not an environment variable ([Policy text](#policy-text-and-its-effective-date)); a `STEADUM_POLICY_DATE` left in `.env` is ignored |

## Sign in

Open `http://localhost:3000`. You are redirected to `/login`; press the development login button. It signs in as `STEADUM_ADMIN_EMAIL`, or else the first address in `STEADUM_ALLOWED_EMAILS` (`dev@steadum.local` by default), and opens `/today`.

The development login works only in the development server with `DEV_LOGIN=1`. Production builds (`make prod-local`, the production image) never show the button, and its API answers 404, whatever `DEV_LOGIN` says.

To sign in as another user, empty `STEADUM_ADMIN_EMAIL` and put another address first in `STEADUM_ALLOWED_EMAILS` (for example `STEADUM_ALLOWED_EMAILS=other@steadum.local,dev@steadum.local`), restart `make up`, sign out and sign in again.

### Real Google sign-in

The tests verify Google ID tokens against a fake key set. To try a real Google account:

1. In the Google Cloud console, create an OAuth 2.0 client of type "Web application", preferably one used only for development. Add `http://localhost:3000` and `http://localhost` as authorized JavaScript origins, without a trailing slash. Redirect URIs are not used. Changes can take minutes to hours to apply.
2. Set `GOOGLE_CLIENT_ID` to the client ID and add your Google address to `STEADUM_ALLOWED_EMAILS` in `.env`, then restart `make up`.
3. Open `http://localhost:3000/login` (not `127.0.0.1`, which is not a registered origin and fails with `origin_mismatch`) and sign in with Google.

An account that is not the admin, not in `STEADUM_ALLOWED_EMAILS`, not on the allowlist, and brings no usable invite, is refused. Account deletion in Settings asks you to sign in with Google again first.

### Invites and the allowlist

Other accounts join through an invite link. The admin (`STEADUM_ADMIN_EMAIL`; the development login by default) manages them in the admin console: the shield icon in the top bar on a phone, or 管理 / Admin at the foot of the sidebar on a desktop (`/admin`, which opens `/admin/invites`; `/admin/allowlist` is the second section).

- **Issue**: 招待リンクを発行 / Create invite link, optionally bound to one address (API: `POST /api/v1/admin/invites` with `{}` or `{ "email": "..." }`). The link, `/invite#<token>`, is shown only right after it is issued, with a copy button: the database keeps only the token's hash. A lost link is revoked and a new one issued.
- **Revoke**: 取り消す / Revoke on an active link (API: `DELETE /api/v1/admin/invites/<id>` with `{ "version": n }`).
- **Allowlist**: the accounts that may sign in, by address and registration date (API: `GET /api/v1/admin/allowlist`).
- **Using a link**: the token is in the URL fragment, so no request line or access log carries it. The `/invite` page posts it to `POST /api/v1/auth/invite`, which keeps it in an httpOnly cookie, clears the fragment and goes to `/login`. The next Google sign-in uses the invite (once, within 7 days, unless revoked) and puts the account on the allowlist. Trying it end to end needs the real Google sign-in above with a second Google account.
- **Everyone else**: every `/api/v1/admin/*` address answers with the same JSON 404 as an `/api/v1` address that does not exist, and every `/admin/**` address with the same not-found page as any unknown address. Only the admin's pages carry the console link.

## Make targets

| Command | What it does |
| --- | --- |
| `make up` | Postgres, migrations, seed, `next dev` (see above) |
| `make down` | Stop Postgres (data is kept) |
| `make migrate` | Apply the migrations to the development database |
| `make seed` | Load the shared seed data (idempotent) |
| `make typecheck` | `next typegen` and `tsc --noEmit` |
| `make lint` | ESLint |
| `make db-check` | `drizzle-kit check`, and that the schema and `db/migrations` agree (run `npm run db:generate` after a schema change) |
| `make test` | Unit tests (Vitest, `tests/unit` and `src/**/*.test.ts(x)`) |
| `make test-int` | Integration tests (Vitest against a real Postgres, `tests/integration`) |
| `make e2e` | Production build, then Playwright against the standalone server (installs Chromium if it cannot start) |
| `make e2e-dev` | The development-build suite (`*.dev-spec.ts`): Playwright against `next dev` with React StrictMode, on its own port and database. Stops if `make up` is running in the same checkout |
| `make build` | `next build` |
| `make infra-check` | Terraform `fmt -check`, `init -backend=false` and `validate`, plus static checks of the public ports, lifecycle rules and user-data. Never plans. Needs the registry only until the provider cache (`~/.terraform.d/plugin-cache`) holds the locked provider; after that it runs offline |
| `make shellcheck` | Static analysis of the shell scripts under `deploy/` and `scripts/` |
| `make verify` | All of the above checks, in order (`e2e-dev` right after `e2e`, never at the same time). Non-zero if any fails |
| `make prod-local` | The production image on this machine behind Caddy (see below) |
| `make release-dry-run` | Build the linux/amd64 production image and print its digest. Pushes nothing |
| `make release-rehearsal` | The release, rollback and restore scripts against a fake production host on this machine |

## Tests

Run `make verify` before you open a pull request. It is the only gate; there is no CI. The only GitHub Actions workflow builds tagged releases ([deployment.md](deployment.md#tagged-releases-github-actions)).

- Integration and E2E runs each create their own database (`steadum_t_<pid>_<rand>`), apply `db/migrations` and the seed, and drop it at the end (`tests/support/test-database.ts`). Databases left behind by a crashed run are removed by the next run. Several checkouts can run `make verify` at the same time.
- Inside one run, all integration test files share that database and run in parallel. Connect with `getTestDb()` from `tests/support/db.ts`, create owners and addresses with `uniqueTestId()` / `uniqueTestEmail()`, and scope every assertion to your own owner. Treat the seed data as read-only.
- E2E picks a free port and starts the production server itself (`tests/e2e/global-setup.ts`). Timeouts: 10 s per expectation, 60 s per test, no retries. Override the worker count with `E2E_WORKERS=3` or `E2E_WORKERS=50%`, and Vitest's with `VITEST_WORKERS=4`.
- The E2E server allows 10 refused sign-ins per client address in 15 minutes, and every browser of a run comes from 127.0.0.1, so refused sign-ins share that budget. So `tests/e2e/fixtures.ts` gives every test an address of its own (`X-Forwarded-For`, from `tests/e2e/support/client-address.ts`), and the main E2E server trusts 127.0.0.1 as its proxy, so that header names the client. Import `test` from `tests/e2e/fixtures.ts`.
- E2E never needs the internet. The fixtures stop every browser request to a host other than this machine and fail the test that made it (`tests/e2e/support/network-guard.ts`); Google's sign-in script gets an inert stand-in (a `Google (E2E stub)` button) unless the spec routes it itself. Use `browser.newContext()` (guarded too), not `browser.newPage()`.
- Visual snapshots (`tests/e2e/visual`) are compared on macOS. After a visual change, update them with `npx playwright test tests/e2e/visual --update-snapshots` and review the new images.
- The production E2E cannot catch problems that only occur under React StrictMode in development, so `make verify` also runs `make e2e-dev`: a small suite (`tests/e2e/support/dev-build/*.dev-spec.ts`) against `next dev`, one worker, after the production E2E has finished, so the two browser runs never overlap. It takes about 40 s alone and about 36 s inside `make verify`. It clears `.next/dev` first and refuses to start while `make up` runs in the same checkout, so stop `make up` before `make verify`. Run it alone with `make e2e-dev`.
- Running Vitest directly (`npx vitest run ...`) skips the npm `pre*` scripts; run `npm run i18n:generate` first.

## Production-like checks

These are heavy, so they are not part of `make verify`. None of them contacts a real server. `make prod-local` and `make release-rehearsal` both use `https://localhost:8443`; do not run them at the same time.

- `make prod-local` builds the production image for the native architecture and starts Caddy, the app and Postgres from `deploy/production/compose.yaml`. It checks health and version through Caddy, the security headers, the container hardening, that the server connects as the non-superuser `steadum_app`, the migrations and seed, a restart, and a backup restore. `PROD_LOCAL_KEEP=1 make prod-local` leaves the stack running (Caddy's internal CA signs the certificate, so the browser warns); remove it with `docker compose -p steadum-prod-local down -v --remove-orphans`. `PROD_LOCAL_HTTPS_PORT` changes the port.
- `make release-rehearsal` runs the real release scripts against a local registry and a local compose project standing in for the host: a first release, a second release with a real backup, a rollback from a broken image and a restore. It uses the HEAD commit, so commit first.

## Messages (i18n)

UI text lives in `messages/` and is merged per locale by `src/i18n/messages.ts`:

- `messages/<locale>.json`: the original combined file. Do not add new text here.
- `messages/<locale>/<namespace>.json`: one file per feature; the file name is the top-level namespace (`messages/en/workouts.json` is `useTranslations("workouts")`). Add new text here, in both `ja` and `en`. Namespaces are camelCase and must not repeat a top-level key of `messages/<locale>.json`.

`npm run i18n:generate` writes `src/i18n/namespaces.generated.ts` (git-ignored), which imports the namespace files. It runs on `npm ci` and before `dev`, `build`, `typecheck`, `test` and `test:int`. If you create a namespace file while `npm run dev` is running, run it by hand. The unit tests check that `ja` and `en` have the same keys and no empty strings, and the message types come from the merged catalog, so a missing key is a type error.

### Policy text and its effective date

The privacy policy and the terms are the `privacy`, `terms` and `contactEmail` parts of `messages/ja/legal.json` and `messages/en/legal.json`. Their effective date and a SHA-256 of that text are committed in `src/features/legal/policy-version.ts`, and `tests/unit/legal/policy-version.test.ts` fails when the text no longer matches the hash. In the PR that changes the text, set `POLICY_EFFECTIVE_DATE` to the planned release day and `POLICY_TEXT_SHA256` to the hash the failing test prints. Other keys of `legal.json` (the links, the back links, the date label) are not part of the hash.

## Food tables (MEXT)

The common food catalog holds the Standard Tables of Food Composition in Japan (8th rev., 2023 supplement) from MEXT, as the committed data file `src/server/db/seed-data/mext-2023.json`; the seed writes it as common foods of origin `table` and cites the edition in `food_sources`. `src/server/db/seed-data/twins.ts` pairs seed foods with their table rows, which the seed updates in place (same id). The Excel files are not committed.

To rebuild the data file from a new MEXT release:

1. Download the main-table Excel (「第2章（データ）」) and the errata Excel (「正誤表（データ）」) from https://www.mext.go.jp/a_menu/syokuhinseibun/mext_00001.html into a new, empty folder outside the repository, and update `MEXT_FILE_URLS` in `scripts/foods/import-mext.ts` if the addresses changed.
2. `npx tsx scripts/foods/import-mext.ts --main <main.xlsx> --errata <errata.xlsx> --retrieved-on <YYYY-MM-DD>`. It finds the columns by their Tagname, applies the errata and stops without writing on a missing column, an unreadable cell or an errata item the table matches neither before nor after. It prints counts (foods, missing values, negative sugar set to no data, errata applied or already in the table).
3. Review the diff of `mext-2023.json` (one food per line), update the tests that pin the edition (`tests/unit/foods/mext-data.test.ts`), and run `make verify`. Reseeding updates changed values in place and archives foods the new file dropped; entries keep their snapshots.
4. Give every new 食品番号 a display name in `src/server/db/seed-data/mext-2023.names.json` (and drop the entries of foods the release removed). Each entry holds the everyday Japanese `name`, the English `nameEn`, and optionally a hiragana `reading` of a kanji name, everyday `aliases` and English `aliasesEn`; they are drafted by hand (or in a Claude Code session) from the official name, never by an API call at runtime, and reviewed in the pull request. `npx tsx scripts/foods/validate-names.ts` checks the file (one entry per 食品番号, sorted; known keys only; no number anywhere, so no nutrient value can come in through it; a seed twin keeps its seed names; no name repeats another common food's) and `--write` puts it in its canonical one-line-per-food form; the unit tests run the same check. The seed stops if a table food has no name. Name a dry, powder, leaf or concentrate form so the name says it (「昆布茶(粉末)」, 「煎茶(茶葉)」), and keep one name per series. The hand-written typical foods get their everyday search words from `src/server/db/seed-data/typical-terms.ts`; at an equal match the typical food lists before the table's rows, so give a typical food the short word people type when a table row has it as an alias.
5. Give the everyday table foods a natural portion in `src/server/db/seed-data/mext-2023.portions.json` (and drop the entries of foods the release removed). Each entry lists 1 to 12 portions of one 食品番号 (`kind` `serving` or `package`, the Japanese `label` and English `labelEn`, and `grams` of edible part: the tables are per 100 g of edible part, so an egg's portion is without its shell). The tables have no portions, so every one is an estimate, drafted by hand (or in a Claude Code session) from the official name, food group and refuse rate, never by an API call at runtime, reviewed in the pull request, and shown with 「約」. A drink's 「コップ1杯」 is stored as 200 g (dairy 206 g) and a hot drink's 「カップ1杯」/「湯のみ1杯」 as 150 g. A seed twin keeps its seed portions and has no entry. `npx tsx scripts/foods/validate-portions.ts` checks the file (one entry per 食品番号, sorted, no twin; known keys only; no number but a portion's grams, so no nutrient value can come in through it; grams > 0 and at most 100000 with 3 decimals; no repeated label) and `--write` puts it in its canonical one-line-per-food form; the unit tests run the same check and keep `tests/unit/foods/everyday-foods.ts` (the everyday foods that must have a portion) covered. The seed stops if a portion names a twin or a 食品番号 the tables lack, and removes a common candidate the file no longer gives.
6. Check the recipe dishes in `src/server/db/seed-data/dishes.json` against the new release. Each dish is a list of catalog foods (`mext-<食品番号>`, or a seed twin's slug such as `rice-cooked`) with their grams in one portion (cooked forms where the tables have them, seasonings included), the portion's cooked weight `grams` (water added or lost in cooking included), one `portion` label, and names like the table foods' (`name`, `nameEn`, optional `reading`, `aliases`, `aliasesEn`). The file holds no nutrient value: the seed computes each dish's per-100 g values from its components' rows on every run (Σ value × grams / cooked grams, rounded once), so a table update recomputes them, and a value any component lacks is missing for the dish. Drafted by hand (or in a Claude Code session), never by an API call at runtime, and reviewed in the pull request. Use only components with a complete row where one exists, so one trace seasoning does not blank a dish's value: みりん is みりん風調味料 (17054), めんつゆ is だし + しょうゆ + 砂糖, 洋風だし is 固形ブイヨン (17027) with the water counted in the cooked weight, 酒 is 日本酒(普通酒) (16001), white wine is 料理酒 (17138) or 16001 (ワイン(白) lacks 糖質 and 食物繊維), and pepper, mustard and wasabi in trace amounts are left out. Check seasoning across siblings (おにぎり, 茶漬け, 丼, the noodle soups, ramen, 汁物, 鍋): salt per portion within a group should not differ by 1.5 times or more unless the dish explains it (a dipping-sauce 鍋 against a broth 鍋, a full 太巻き against a 細巻き); justify any such gap in the pull request. `npx tsx scripts/foods/validate-dishes.ts` checks the file (known keys only; no number but grams; every component a table food of the catalog, not repeated; grams > 0 and at most 100000 with 3 decimals; a cooked weight between half and 4 times its components'; no name repeats another common food's) and `--write` puts it in its canonical one-line-per-dish form; the unit tests run the same check and keep `tests/unit/foods/everyday-dishes.ts` covered. The seed stops if a component is not a table food of the catalog, archives a dish the file drops, and keeps the entries logged before with the values they were logged with.

## Project layout

```
src/app/          routes, and the HTTP API under /api/v1
src/server/       server-only code (database client in src/server/db, API helpers in src/server/http)
src/shared/       zod schemas, types and pure functions shared by server and client
src/client/       client-side helpers (API client, offline mutation queue)
src/ui/           design system components
src/features/     screens, one directory per feature
src/i18n/         next-intl setup and the message catalog
messages/         UI text per locale
db/migrations/    SQL migrations generated by drizzle-kit (npm run db:generate)
tests/            unit, integration and e2e tests, and shared test support
deploy/           production assets: container start-up, Caddy, production compose, release scripts, Terraform
docs/             this guide, the deployment guide and the design contract
```

New API handlers follow `src/server/http/README.md`. Merged migrations are never edited; a schema change adds a new migration with `npm run db:generate`. (The one exception was the squash into `0000_init` before production first ran the app.)

## Health endpoints

- `GET /api/v1/health/live` returns `200 {"status":"live"}`.
- `GET /api/v1/health/ready` returns `200 {"status":"ready"}` when the database answers, and `503 {"status":"not_ready"}` when it does not.
- `GET /api/v1/version` returns `200 {"release":"<RELEASE>","tag":<RELEASE_TAG or null>}`: `release` is `local` when `RELEASE` is unset, and `tag` is the string `"vX.Y.Z"` only when `RELEASE_TAG` is exactly that form, otherwise `null` (for example `{"release":"local","tag":null}`).
