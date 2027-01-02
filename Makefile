# Local quality gate. `make verify` is the only gate (no CI).
SHELL := /bin/bash
.SHELLFLAGS := -eu -o pipefail -c
# Prerequisites run in the order written; a failure stops make with non-zero.
.NOTPARALLEL:

COMPOSE := docker compose -f $(CURDIR)/compose.yaml

.PHONY: deps up down db env migrate seed typecheck lint db-check test test-int e2e e2e-dev build infra-check verify prod-local

# Shared local Postgres (fixed compose project `steadum`, 127.0.0.1:5432).
# Several worktrees may call this at once; retry once if the create races.
db:
	@$(COMPOSE) up -d --wait db >/dev/null 2>&1 || { sleep 2; $(COMPOSE) up -d --wait db; }

env:
	@test -f .env || cp .env.example .env

# Dependencies: reinstall only when package-lock.json changed since the last
# install (npm ci writes node_modules/.package-lock.json). Keeps `make up`
# working right after pulling a change that adds or swaps a package.
node_modules/.package-lock.json: package-lock.json
	npm ci

deps: node_modules/.package-lock.json

# Development database (DATABASE_URL from .env). Both are idempotent.
migrate: deps db env
	npm run db:migrate

seed: migrate
	npm run db:seed

up: seed
	npm run dev

down:
	$(COMPOSE) down

typecheck:
	npm run typecheck

lint:
	npm run lint

# Schema and db/migrations must agree (no forgotten `npm run db:generate`).
db-check:
	npm run db:check

# The spec-coverage reference check reads <repo>/private, from worktrees too
# (HARNESS-7); the first line says whether it runs or is skipped, and why.
test:
	npx tsx tests/unit/harness/private-dir-cli.ts
	npm test

test-int: db
	npm run test:int

build:
	npm run build

# Runs against the production build; `build` is a prerequisite, so inside
# `make verify` the build runs once and the later `build` gate is already made.
e2e: db build
	node tests/e2e/ensure-browser.mjs
	npm run e2e

# The development-build suite (tests/e2e/support/dev-build, *.dev-spec.ts):
# `next dev` with React StrictMode on its own port and database, for defects
# the production build cannot show (QA-1). Part of `verify` since HARNESS-8,
# right after `e2e`; .NOTPARALLEL keeps the two browser runs from overlapping.
# It refuses to start while a `next dev` (`make up`) runs in this checkout.
e2e-dev: db
	node tests/e2e/ensure-browser.mjs
	npm run e2e:dev

# Terraform fmt/validate plus the port, lifecycle and user-data contract
# (deploy/terraform/check.sh). Needs the terraform CLI, and registry access for
# `init -backend=false` until the shared provider cache holds the pinned
# provider; from then on init reads only the cache (-plugin-dir,
# scripts/terraform-init.sh) and runs offline. Fails rather than skips without
# them. Never plans. The cache is shared by every worktree; check.sh
# serializes init on it.
export TF_PLUGIN_CACHE_DIR ?= $(HOME)/.terraform.d/plugin-cache

infra-check:
	@mkdir -p "$(TF_PLUGIN_CACHE_DIR)"
	deploy/terraform/check.sh

verify: typecheck lint db-check test test-int e2e e2e-dev build infra-check
	@echo "verify: all gates passed"

# Production-equivalent stack on this machine (native arch image, caddy + app
# + db from deploy/production/compose.yaml), checked over https://localhost
# and torn down. Heavy, so not part of `verify`. PROD_LOCAL_KEEP=1 keeps it up.
prod-local:
	deploy/container/prod-local.sh

# --- release (B-071) ---
.PHONY: shellcheck release-dry-run release release-rehearsal

# Static analysis of every shell script (local shellcheck or its pinned image).
# Added to `verify` here so the line above stays untouched; the recipe of
# `verify` still runs only after every prerequisite has passed.
shellcheck:
	deploy/release/shellcheck.sh

verify: shellcheck

# Build the linux/amd64 production image (QEMU on arm64) and print its tag and
# digest. Pushes nothing, never contacts production. Not part of `verify`.
release-dry-run:
	deploy/release/release.sh --dry-run

# Production release: push to GHCR → ssh → backup → replace → health →
# rollback on failure. Needs PRODUCTION_HOST and GHCR_IMAGE (see
# deploy/release/release.sh). Agents never run this target.
release:
	deploy/release/release.sh

# Create the annotated release tag vX.Y.Z on HEAD (which must be origin/main)
# and push only that tag (REL-3). The release workflow on GitHub then builds
# and pushes the image and creates the GitHub Release. Deploys nothing.
# NOTES is the user-facing notes file ([ja] required, [en] optional) that
# becomes the tag message and the in-app changelog, or "none" (CHANGELOG-1);
# deploy/release/draft-notes.sh drafts it. The notes are shown and the tag is
# created after a "y", or at once with YES=1.
NOTES ?= tmp/release-notes.md
YES ?=
.PHONY: tag
tag:
	NOTES="$(NOTES)" YES="$(YES)" deploy/release/tag.sh "$(VERSION)"

# Deploy the released tag vX.Y.Z (REL-4): resolve it to the digest its GitHub
# Release recorded (steadum-image.env), check that the digest resolves, then
# the remote steps of `make release` (bundle of the tagged commit over scp,
# remote-deploy.sh over ssh: backup, health checks, rollback on failure).
# Builds nothing. Same environment as `make release` (PRODUCTION_HOST,
# GHCR_IMAGE, ...). Agents never run this target.
.PHONY: deploy
deploy:
	deploy/release/deploy-tag.sh "$(TAG)"

# The real release / rollback / backup / restore path against a fake
# "production host" on this machine (local registry, local compose project,
# ssh/scp replaced by local commands). Heavy, so not part of `verify`.
release-rehearsal:
	deploy/release/rehearsal/rehearsal.sh
