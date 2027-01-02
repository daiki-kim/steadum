# Deployment

How to self-host Steadum on a single Linux host with Docker Compose, release new versions, roll back, and back up and restore the database. For local development, see [development.md](development.md).

In the examples, `$` is your own machine and `host$` is a shell on the server. Replace `example.com`, `<host>` and similar placeholders with your own values, and keep real addresses and secrets out of the repository.

## Architecture

One host runs three containers from `deploy/production/compose.yaml` (compose project `steadum-production`, files in `/opt/steadum`):

- **caddy**: the only service published on the host (80/tcp, 443/tcp and 443/udp). It obtains TLS certificates from Let's Encrypt for `STEADUM_DOMAIN`, sets the security headers (`deploy/caddy/Caddyfile`) and proxies to the app.
- **app**: the production image built from `Dockerfile`, a single Next.js standalone process serving the UI and `/api/v1` on port 3000. It runs as a non-root user with a read-only root file system, no capabilities and resource limits. On every start, `bootstrap.mjs` creates the `steadum_v1` database if it is missing, applies the migrations, loads the seed data and creates or repairs the `steadum_app` role, and only then starts the server. If that fails, the server does not start.
- **db**: PostgreSQL 17. It is not published on the host.

Networks: `backend` is internal (Caddy, app and db; Caddy has the fixed address `172.30.0.2`, which the app trusts as its only proxy), `edge` connects Caddy to the outside, and `egress` gives the app outbound access only (it fetches Google's signing keys to verify sign-ins).

The app server connects as `steadum_app`, which is not a superuser and has only data (DML) rights on `steadum_v1`. The superuser `steadum` is used only by the start-up step and by backups.

All base images are pinned by digest. Migrations only move forward and are applied when the app starts.

### Optional: Terraform for AWS

`deploy/terraform` describes the AWS resources the author uses. You can run the stack on any host with Docker instead.

- a Lightsail instance (Ubuntu 24.04, IPv4-only) with a static IP and its public ports
- a Route 53 hosted zone and A record for the production domain
- a private, encrypted and versioned S3 bucket for backups, with lifecycle expiry
- a dedicated IAM user for the host's backup uploads

Stateful resources (instance, static IP, bucket, zone) have `prevent_destroy`. The instance ignores later changes to user-data (`deploy/terraform/user-data.sh.tftpl`), so user-data changes only affect newly created hosts. Copy `terraform.tfvars.example` to `terraform.tfvars` (git-ignored), set `aws_profile` and `operator_cidrs`, and set the domain variables in `variables.tf` (`route53_zone_name`, `production_domain`, and the `legacy_*` / `enable_legacy_production_record` settings) to your own domain. Always review `terraform plan` before `terraform apply`; no script in this repository runs either. Terraform state is local (no backend is declared) and is never committed.

## Host requirements

- Linux with bash, coreutils, curl, Docker and Docker Compose 2.20.0 or later. Node.js is not needed on the host.
- The AWS CLI v2, configured with the backup IAM user's key, if backups go to S3.
- A user (by default `ubuntu`) that can run `docker` and passwordless `sudo` (used to install the backup timer), reachable over SSH with a key.
- `/opt/steadum` owned by that user with mode `750`, containing `releases/` and `backups/`.
- DNS for your domain pointing at the host before Caddy starts, or the ACME challenge fails and uses up the rate limit.

## Configuration (`/opt/steadum/.env`)

Compose reads `/opt/steadum/.env`; the app container only receives the variables `compose.yaml` lists. Start from `deploy/production/env.example`. The file holds secrets: create it on the host with mode `600`, and do not copy it around or leave it in shell history.

| Variable | Purpose |
| --- | --- |
| `STEADUM_DOMAIN` | The hostname(s) Caddy serves. Several are separated by a comma and a space (`"a.example.com, b.example.com"`) |
| `ACME_EMAIL` | Contact address for Let's Encrypt |
| `POSTGRES_PASSWORD` | Password of the Postgres superuser `steadum`. Keep it unchanged for an existing database volume |
| `POSTGRES_APP_PASSWORD` | Password of `steadum_app`, the role the app server uses (see below) |
| `SESSION_SECRET` | Key for the session cookies (see below) |
| `STEADUM_ALLOWED_EMAILS` | Comma-separated Google account addresses allowed to sign in: the allowlist's first entries (the allowlist lives in the database; other accounts join through invites). No admin rights |
| `STEADUM_ADMIN_EMAIL` | The one admin's Google address (exactly one; the container refuses to start with more). It may sign in, issue invite links and read the allowlist (the admin console, `/admin`, linked from the admin's top bar and sidebar). Empty means no admin |
| `GOOGLE_CLIENT_ID` | OAuth client ID for Google sign-in, read at runtime. Add `https://<your domain>` as an authorized JavaScript origin of that client |
| `STEADUM_CONTACT_EMAIL` | Optional. The address `/privacy` and `/terms` give for questions, disclosure requests and complaints; the operator's name is given on request through it. Unset (or not a single address): the pages keep a generic contact sentence; a value that is set but not one address is also logged as one warning at startup (the variable's name, never its value). Read per request, so a change needs only `docker compose up -d app` |
| `AWS_S3_BUCKET` | Backup bucket. Not passed to any container |
| `STEADUM_IMAGE`, `RELEASE_SHA` | The digest-pinned image and its commit. `make release` rewrites them; do not edit them by hand |

The effective date under `/privacy` and `/terms` ships with the image (`src/features/legal/policy-version.ts`), so a release that changes the policy text needs no host edit. `STEADUM_POLICY_DATE` is no longer read: `compose.yaml` does not pass it to the app, so a `STEADUM_POLICY_DATE=` line left in `/opt/steadum/.env` is ignored and can be deleted.

Secret rules, checked by the container before it touches the database (it refuses to start otherwise, and the error never quotes the value):

- `SESSION_SECRET` must be at least 32 random bytes, encoded as hex or base64. The `env.example` placeholder, the development value and shorter values are rejected. Generate it with `openssl rand -hex 32`. Changing it signs everyone out and also invalidates every outstanding invite link (the stored invite hashes are keyed from it); issue new invites afterwards.
- `STEADUM_ADMIN_EMAIL` holds at most one address (spec: one admin); a list is rejected.
- `POSTGRES_APP_PASSWORD` follows the same rule, as hex or base64url (no characters a URL would need escaped). Generate it with `openssl rand -hex 32`. It must differ from `POSTGRES_PASSWORD`; the placeholder, the local development password and typed patterns are rejected. The start-up step creates the role on the first start and resets its password to this value on every start, so changing it needs only a restart of `app`.

`compose.yaml` builds both database URLs from these values: `BOOTSTRAP_DATABASE_URL` (superuser, used only by the start-up step and unset before the server starts) and `DATABASE_URL` (`steadum_app`, used by the server). Neither is written in `.env`.

To check a `.env` against a new `compose.yaml` before a release:

```sh
host$ docker compose --project-directory /opt/steadum --env-file /opt/steadum/.env \
  -f /tmp/steadum-compose-check.yaml config --quiet && echo compose-ok
```

## Release

Releases are built on your machine and deployed over SSH. You need Docker with buildx, a container registry you can push to (the scripts are written for GHCR; log in with `docker login ghcr.io` first), SSH access to the host, and a clean checkout (the release refuses to run with uncommitted changes). If the registry package is private, log in on the host too.

```sh
$ make release-dry-run                              # build the linux/amd64 image, print its digest; pushes nothing
$ export PRODUCTION_HOST=<host>
$ export GHCR_IMAGE=ghcr.io/<owner>/steadum         # repository only, no tag or digest
$ make release
```

Optional variables: `PRODUCTION_USER` (default `ubuntu`), `PRODUCTION_DIR` (default `/opt/steadum`), `SSH_CMD` and `SCP_CMD`, and `DEPLOY_WAIT_TIMEOUT` on the host side (seconds, default 300).

`make release` (`deploy/release/release.sh`, then `remote-deploy.sh` on the host):

1. Builds the linux/amd64 image, pushes `<GHCR_IMAGE>:<sha>` and deploys by the pushed digest, never by tag.
2. Copies the release bundle (compose file, Caddyfile, scripts, systemd units) to `/opt/steadum/releases/<sha>/`.
3. On the host, stopping at the first failure: checks the Compose version, validates the new compose file against `.env`, records the running release as the rollback target, pulls the image, backs up the database (no deploy without a backup, except on a fresh host where it does not exist yet), saves the current files to `/opt/steadum/rollback/`, installs the new files, starts with `up --wait`, and checks the app's readiness and version directly and through Caddy.
4. If a check fails, rolls back automatically to the previous release and exits non-zero. On success, installs the backup script and the daily timer.

Only one deploy or rollback runs at a time (a lock in `/opt/steadum/.deploy.lock`).

After a release:

```sh
$ curl -sS https://example.com/api/v1/health/ready     # {"status":"ready"}
$ curl -sS https://example.com/api/v1/version          # {"release":"<the released sha>","tag":null}
```

Then sign in with Google in a private browser window and check the browser console for Content Security Policy errors.

`/api/v1/version` reports the commit as `release` and, for an image built by the release workflow below, its release tag as `tag` (`"v1.4.0"`); an image built by `make release` reports `"tag":null`. The deploy checks accept only these two forms; `make deploy` (below) accepts only the tag it deploys.

## Tagged releases (GitHub Actions)

Pushing a tag `vX.Y.Z` on a commit of `main` runs `.github/workflows/release.yml` on a GitHub-hosted runner. It builds the same linux/amd64 image as `make release` (`deploy/release/build-image.sh`, with the tag baked in as `RELEASE_TAG`), pushes `ghcr.io/<owner>/steadum:vX.Y.Z` and `:<sha>`, and creates a GitHub Release. It deploys nothing and is not a quality gate: run `make verify` locally before tagging. Deploy the release with `make deploy` (below).

```sh
$ git switch main && git pull --ff-only
$ deploy/release/draft-notes.sh                     # optional: drafts tmp/release-notes.md from the feat/fix subjects
$ $EDITOR tmp/release-notes.md                      # write the user-facing notes
$ make tag VERSION=1.4.0                            # shows the notes, asks, then creates and pushes the annotated tag v1.4.0 on HEAD
```

The tag message carries the user-facing notes that the app lists as its changelog. `NOTES` names the notes file (default `tmp/release-notes.md`, relative to the repository root; `tmp/` is git-ignored, so the tree stays clean). It is plain UTF-8 text in two blocks: `[ja]` is required, `[en]` is optional (the app shows the Japanese text to English readers when it is missing):

```text
[ja]
- 食品の検索で読み方や別名でも見つかるようにしました

[en]
- Food search now finds foods by reading and other names
```

A blank line starts a paragraph, lines starting with `- ` form a list, and bare `https://` URLs become links in the app; nothing else is interpreted. `NOTES=none` tags a release with no user-facing change (the message is the version alone, and the app does not list it). `deploy/release/draft-notes.sh [FILE]` drafts the file from the `feat`/`fix` subjects since the last release tag; it never overwrites an existing file, and developer subjects need rewriting in user terms.

`make tag` (`deploy/release/tag.sh`) refuses, creating no tag, unless `VERSION` is `X.Y.Z` (a leading `v` is accepted; no pre-release suffix), the notes file exists and is valid, the working tree is clean, `HEAD` is `origin/main` after a fetch, the tag exists neither locally nor on `origin`, and the version is newer than every `vX.Y.Z` tag. The notes are refused when a block other than `[ja]`/`[en]` appears, a block appears twice, text comes before the first block, a block is empty, a block exceeds 2000 characters, the text contains `<` followed by a letter, `/` or `!` (HTML), a CR, a NUL or another control character, or the file is not UTF-8. It then prints the notes as the app will show them and creates the tag only after a `y` at the prompt, or at once with `YES=1`: a tag cannot be edited afterwards (the ruleset below restricts updates), so a wrong note is corrected in the next version's notes. The tag message is `vX.Y.Z`, a blank line, then the blocks, so `git tag -n1` still shows the version alone. The plain git equivalent writes that message into a file and keeps it verbatim: `git tag -a --cleanup=verbatim v1.4.0 -F tmp/tag-message.txt && git push origin refs/tags/v1.4.0` (check the notes first with `node deploy/release/changelog.mjs --check tmp/release-notes.md`).

Every image build (`build-image.sh`: the workflow, `make release` and `make release-dry-run`) bakes the changelog into the image: `deploy/release/changelog.mjs` writes `changelog.json` (`[{ "version", "date", "ja", "en" }]`, the tagger date in UTC, `en` `null` when not written) from every annotated `vX.Y.Z` tag merged into `HEAD` whose message has a `[ja]` block, newest version first, at most 100, and the build copies it to `/app/changelog.json` from the build context `changelog`. Lightweight tags and tags with the bare version message (v0.1.0 to v0.1.3) are left out; a tag whose notes cannot be read is left out with a warning, never failing the build. `make prod-local` passes an empty changelog (`[]`). A build without the `changelog` context fails. To see what an image carries:

```sh
$ make release-dry-run
$ docker run --rm --entrypoint cat steadum-release:<sha> /app/changelog.json
```

The workflow (`deploy/release/ci-release.sh`) first refetches the tags from `origin` (`git fetch --force --tags`: the checkout of a tag push may store the pushed tag as a lightweight ref) and logs what `refs/tags/vX.Y.Z` is. It refuses, before building, a tag that is not an annotated tag object (a lightweight tag: delete it and tag again with `make tag`), whose notes are invalid, that is not `vX.Y.Z`, whose commit is not on `main` or is not the checked-out commit, that is not newer than an earlier release tag on `main`, or whose GitHub Release already exists (tag a new version instead of rebuilding one). A failed run creates no release; delete the tag (`git push origin :refs/tags/v1.4.0` and `git tag -d v1.4.0`) before tagging that version again.

The GitHub Release holds:

- the notes: first `## In-app changelog`, the user-facing blocks of the tag message as plain text in a fenced block (or "No user-facing notes." for `NOTES=none`); then, unchanged, the image tags, digest, digest-pinned reference and commit, and the commits since the previous release tag grouped by conventional commit type (breaking changes, features, fixes, performance, other; merges left out; every commit for the first release);
- the asset `steadum-image.env` with `RELEASE_TAG`, `RELEASE_SHA` and the digest-pinned `STEADUM_IMAGE`, the record that resolves a tag to its digest.

```sh
$ gh release download v1.4.0 --pattern steadum-image.env --output -
```

The workflow has no default permissions; its job gets only `contents: write` (the release) and `packages: write` (the push), and it uses only the workflow's own `GITHUB_TOKEN`. No secret is stored in GitHub. Actions are pinned by commit SHA and the BuildKit image by digest. Runs are grouped per tag: a second run of the same tag waits for the first, and tags pushed in a row each get their own run and release.

The main-branch check runs from the tagged commit's own workflow and scripts, so it stops mistakes, not misuse: a tag on a commit off `main` that edits `ci-release.sh` or the workflow would skip it. Restrict who can create release tags with a tag ruleset: on GitHub, "Settings", "Rules", "Rulesets", "New tag ruleset", target `refs/tags/v*` (include pattern `v*`), enable "Restrict creations", "Restrict updates" and "Restrict deletions", and add only the repository admin role to the bypass list. Then only admins can push, move or delete a `v*` tag (delete one after a failed run as an admin).

`:<sha>` is a moving tag: a later `make release` of the same commit pushes `<repository>:<sha>` again, built without the release tag, and it then points at that image (reporting `"tag":null`). `:vX.Y.Z`, the digest in the release notes and `steadum-image.env` keep pointing at the tagged image; deploy a release by its digest, never by `:<sha>`.

If the GHCR package `steadum` already exists (pushed before with a personal token by `make release`), give the repository write access to it once, or the push is denied: on GitHub, open the package, then "Package settings", "Manage Actions access", add the repository with the "Write" role. A package created by the workflow is linked to the repository and private; log in on the host to pull it.

## Deploying a tagged release

`make deploy TAG=vX.Y.Z` (`deploy/release/deploy-tag.sh`) deploys an image the release workflow built, from your machine, without building anything. It needs the same environment and access as `make release` (`PRODUCTION_HOST`, `GHCR_IMAGE`, the optional variables, SSH access to the host), plus `gh` logged in for the repository and, for a private package, `docker login ghcr.io`.

```sh
$ export PRODUCTION_HOST=<host>
$ export GHCR_IMAGE=ghcr.io/<owner>/steadum         # repository only, no tag or digest
$ make deploy TAG=v1.4.0
```

Before anything reaches the host, it:

1. downloads `steadum-image.env` of the GitHub Release `v1.4.0` and accepts it only with exactly `RELEASE_TAG=v1.4.0`, a 40-hex `RELEASE_SHA` and a digest-pinned `STEADUM_IMAGE` in `GHCR_IMAGE`;
2. fetches the tag from `origin` and checks that it points at `RELEASE_SHA` (a local tag of that name that differs from `origin`'s is refused, never moved);
3. checks that the digest resolves in the registry (`docker buildx imagetools inspect`, which reads the manifest and pulls nothing).

Then it runs the remote steps of `make release`: the release bundle taken from the tagged commit (`git archive`, so neither your branch nor uncommitted changes matter) is copied to `/opt/steadum/releases/<sha>/`, and `remote-deploy.sh` backs up, replaces, checks health and rolls back on failure as described above. The health check also requires the app to report the deployed tag (`{"release":"<sha>","tag":"v1.4.0"}`); the bundles of tags created before `make deploy` existed check only the release.

Deploying an older tag the same way is a way back to an earlier release (the database is not reverted; see Rollback).

## Cutover from the pre-rebuild app

A host that still runs the pre-rebuild app (tag `legacy-v1`, database `steadum`) is not upgraded in place: nothing is carried over. The cutover stops that stack, deletes its database volume (**all of its data**), and the first `make release` starts on a new volume with an empty `steadum_v1` (only the shared catalog). There is no rollback to the pre-rebuild app. `make release` refuses, changing nothing, while an app container that uses another database than `steadum_v1` exists, while the db runs without `steadum_v1` and no release is installed (the old volume), and while the db container is gone but its volume is still there.

On the host, run this block as one piece. It first checks that the host still runs the pre-rebuild app: the installed `compose.yaml` and the app container, if there is one, must point at `@db:5432/steadum?`. Otherwise it stops without changing anything, so running it again after the first release cannot delete `steadum_v1`. The site is down from the `docker rm` until the release is live.

```sh
host$ bash -euo pipefail <<'CUTOVER'
dir=/opt/steadum
project=steadum-production
cd "$dir"
legacy='@db:5432/steadum?'
grep -qF "$legacy" compose.yaml || { echo "cutover: $dir/compose.yaml is not the pre-rebuild app's; nothing was changed" >&2; exit 1; }
apps="$(docker ps -aq --filter "label=com.docker.compose.project=$project" --filter label=com.docker.compose.service=app)"
app="${apps%%[[:space:]]*}"
if [ -n "$app" ]; then
  app_env="$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$app")"
  case "$app_env" in
    *"$legacy"*) ;;
    *) echo "cutover: the app container is not the pre-rebuild app; nothing was changed" >&2; exit 1 ;;
  esac
fi
docker ps -a --filter "label=com.docker.compose.project=$project" --format '{{.Names}}  {{.Image}}  {{.Status}}'
docker ps -aq --filter "label=com.docker.compose.project=$project" | xargs -r docker rm -f
docker network ls -q --filter "label=com.docker.compose.project=$project" | xargs -r docker network rm
docker volume ls --filter "label=com.docker.compose.project=$project"
volume="${project}_postgres-data"
if docker volume inspect "$volume" >/dev/null 2>&1; then
  docker volume rm "$volume"          # IRREVERSIBLE: deletes the old data
fi
volumes="$(docker volume ls -q --filter "label=com.docker.compose.project=$project")"
case "$volumes" in
  *postgres-data*) echo "cutover: a postgres-data volume is still there; remove it (docker volume ls)" >&2; exit 1 ;;
esac
echo cutover-ok
CUTOVER
```

It prints the old containers (write down the app image if you want to remove it later with `docker image rm <image>`), removes the containers and networks of the project by label (the old `compose.yaml` needs variables the `.env` does not hold), lists the project's volumes, removes the database volume `<project>_postgres-data` and ends with `cutover-ok`. If `docker volume ls` shows the database volume under another name, remove that one by hand.

The Caddy volumes (`caddy-data`, `caddy-config`) are kept: they hold the TLS certificates.

Then release from your machine as usual (`make release`, see above). It finds no containers and no database volume, deploys like a fresh host (no backup, no rollback target, a leftover `/opt/steadum/rollback/` is removed), and the app creates `steadum_v1`. Check it:

```sh
host$ docker compose exec -T db psql -U steadum -d postgres -tAc \
  "SELECT string_agg(datname, ',') FROM pg_database WHERE NOT datistemplate AND datname <> 'postgres'"   # steadum_v1
host$ bash /opt/steadum/releases/backup-production.sh       # the first backup of steadum_v1
```

The old app's backups are not deleted by any script. Delete them by hand once the new app works. On the host:

```sh
host$ find /opt/steadum/backups -maxdepth 1 -type f ! -name 'steadum_v1-*' -print   # the old backups; check the list
host$ find /opt/steadum/backups -maxdepth 1 -type f ! -name 'steadum_v1-*' -delete
```

In S3, with an operator profile (the backup IAM user cannot delete):

```sh
$ bucket=<AWS_S3_BUCKET>
$ aws s3 ls "s3://$bucket/postgres/" --profile <operator profile>
$ aws s3 rm "s3://$bucket/postgres/" --recursive --exclude 'steadum_v1-*' --dryrun --profile <operator profile>
$ aws s3 rm "s3://$bucket/postgres/" --recursive --exclude 'steadum_v1-*' --profile <operator profile>
```

The bucket is versioned: the deleted objects stay as noncurrent versions until the lifecycle rule removes them one day later.

## Rollback

Every release saves the state it replaced (compose file, Caddyfile, `.env`, and the digest-pinned image with its release SHA) in `/opt/steadum/rollback/`. Only one level is kept.

```sh
host$ cat /opt/steadum/rollback/release.env                  # the release you would go back to
host$ bash /opt/steadum/releases/backup-production.sh        # back up the current database first
host$ bash /opt/steadum/releases/rollback-production.sh
```

A rollback stops all services and recreates the networks (volumes are kept), so the site is down for a few minutes.

A rollback does **not** revert the database or its migrations. A release whose migrations drop or rename columns cannot be rolled back to an image older than those migrations; check `db/migrations` before rolling back. The same holds for a migration that adds a NOT NULL column without a default (for example `foods.origin` in 0007 and `foods.search_key` in 0008): the older image does not write that column, so after the rollback creating an own food fails. To go further back, or when the older code cannot run on the newer schema, release a fixed commit instead (`git switch --detach <sha>`, then `make release`). To bring back data, restore a backup.

If a rollback fails, inspect `docker compose ps -a` and `docker compose logs --tail 100 caddy app db` in `/opt/steadum`. Never use `docker compose down -v`: it deletes the database volume.

## Backup

`backup-production.sh` dumps `steadum_v1` from the running db container (`pg_dump --format=plain --no-owner --no-privileges`), writes `steadum_v1-<UTC time>.sql.gz` and a `.sha256` file, checks that the dump is complete and uploads both to `s3://<AWS_S3_BUCKET>/postgres/` with server-side encryption.

- Backups run daily from `steadum-backup.timer` (03:00 UTC, with up to 15 minutes of random delay; missed runs are caught up after boot), and before every release.
- Local copies in `/opt/steadum/backups/` are kept for 7 days (`BACKUP_KEEP_DAYS`). In S3, backups expire after `backup_retention_days` (35 by default), and deleted or expired versions are removed one day later.
- Grants are not part of the dump; the app's start-up step recreates them.
- The backup IAM user can read and write backups but cannot delete them.

Take a manual backup before any manual change to the database:

```sh
host$ bash /opt/steadum/releases/backup-production.sh
host$ systemctl list-timers steadum-backup.timer             # check the timer
```

## Restore

### Test a backup locally

`deploy/release/restore-backup.sh` restores a backup into a local, empty database whose name contains `restore`, on `127.0.0.1` or `localhost`, only with `STEADUM_RESTORE_REHEARSAL=1` and a matching `.sha256`. Backups contain personal data: keep them in a temporary directory outside the repository and delete them afterwards.

```sh
$ work="$(mktemp -d)"                                        # put the .sql.gz and its .sha256 here (e.g. aws s3 cp)
$ make db
$ docker exec steadum-db-1 psql -U steadum -d postgres -c "CREATE DATABASE steadum_restore_check"
$ BACKUP_FILE="$work/steadum_v1-<stamp>.sql.gz" STEADUM_RESTORE_REHEARSAL=1 \
  RESTORE_TARGET_DATABASE_URL=postgres://steadum@127.0.0.1:5432/steadum_restore_check \
  PSQL="docker exec -i steadum-db-1 psql" \
  deploy/release/restore-backup.sh
$ docker exec steadum-db-1 psql -U steadum -d postgres -c "DROP DATABASE steadum_restore_check"
$ rm -rf "$work"
```

### Restore production

Keep the current database under another name, load the backup into a new empty `steadum_v1`, and start the app. If anything fails, renaming the old database back undoes the restore.

```sh
host$ cd /opt/steadum
host$ file=backups/steadum_v1-<stamp>.sql.gz                 # or download it and its .sha256 from S3
host$ (cd backups && sha256sum -c "$(basename "$file").sha256")
host$ bash /opt/steadum/releases/backup-production.sh        # keep the broken state too
host$ docker compose stop caddy app                          # db keeps running
host$ old="steadum_v1_broken_$(date -u +%Y%m%dt%H%M%Sz)"
host$ docker compose exec -T db psql -U steadum -d postgres -v ON_ERROR_STOP=1 \
  -c "ALTER DATABASE steadum_v1 RENAME TO $old" -c "CREATE DATABASE steadum_v1"
host$ gzip -dc "$file" | docker compose exec -T db psql -U steadum -d steadum_v1 \
  -v ON_ERROR_STOP=1 --single-transaction --quiet >/dev/null && echo restore-ok
host$ docker compose up -d --wait                            # migrations, seed and grants are reapplied
```

If `restore-ok` is not printed, undo it with `DROP DATABASE steadum_v1` and `ALTER DATABASE $old RENAME TO steadum_v1`, then start again. Data entered after the backup's time is lost. Drop the renamed database once you are sure you no longer need it; it is not backed up.

`make prod-local` runs this same restore procedure locally on every run, and `make release-rehearsal` restores a backup taken by the release scripts.

## Changing the domain

To serve a new hostname without breaking sign-in:

1. Add `https://<new domain>` to the OAuth client's authorized JavaScript origins first.
2. Create the DNS record and wait until the name resolves to the host from public resolvers.
3. Serve both names: set `STEADUM_DOMAIN="<new domain>, <old domain>"` in `.env`, validate with `docker compose run --rm --no-deps caddy caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`, and apply with `docker compose up -d caddy` (`restart` keeps the old environment).
4. After the new name works, remove the old DNS record, then set `STEADUM_DOMAIN` to the new name only, and remove the old origin from the OAuth client.

With Terraform, change record toggles such as `enable_legacy_production_record` through their defaults in `variables.tf` in a reviewed change, not in the git-ignored `terraform.tfvars`.

The Caddyfile sends HSTS with `includeSubDomains`. Once the apex domain has been served, browsers open every subdomain over HTTPS only for a year.

## Security notes

- **SSH access (`operator_cidrs`)**: Terraform opens 22/tcp only to the IPv4 CIDRs in `operator_cidrs` and to the Lightsail browser SSH client (`lightsail-connect`). Set it only in the git-ignored `terraform.tfvars`. There is no default, so a missing value fails the plan; `0.0.0.0/0`, prefixes shorter than `/16`, addresses with host bits set, IPv6 and an empty list are rejected. When your address changes, update the list and apply again; do not edit the firewall in the Lightsail console, since the next apply silently reverts it. 80/tcp, 443/tcp and 443/udp are open to any IPv4 address; no other port is published.
- **Backup key restricted by source IP**: every statement of the backup IAM user's policy has an `aws:SourceIp` condition for the host's static IP, so a leaked key cannot be used elsewhere. Do not enable the S3 dual-stack endpoint (`use_dualstack_endpoint`) in the host's AWS CLI: S3 would see the host's IPv6 address and every upload would fail with `AccessDenied`, which also blocks releases. The key is not managed by Terraform; rotate it regularly (for example every 90 days) and never commit it.
- **IPv4 only**: the instance is created with `ip_address_type = "ipv4"`, so nothing is reachable over IPv6. Publish only A records for the domain.
- **sshd**: new hosts get `/etc/ssh/sshd_config.d/00-steadum.conf` from user-data, which disables password and keyboard-interactive authentication and root login.
- **Pinned images**: base images are pinned by digest and do not pick up security fixes on their own. Refresh the pins regularly; `tests/unit/release/base-images.test.ts` checks that the pins and the Node.js version lines agree.
- **Sign-in**: only the admin (`STEADUM_ADMIN_EMAIL`), the Google accounts in `STEADUM_ALLOWED_EMAILS` and the accounts on the database allowlist, which joined through a single-use invite link, can sign in. An environment address that has signed in once is on the allowlist, so removing it from the environment does not take away access (for the admin, only admin rights). Invite tokens travel in the link's URL fragment, so they never appear in Caddy's or the app's logs. The development login does not exist in production builds.
