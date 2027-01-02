# syntax=docker/dockerfile:1.7
# Single production image: the Next.js standalone server (UI and /api/v1).
# Start-up: bootstrap.mjs (create database if missing → drizzle migrations →
# idempotent seed), then server.js. See deploy/container/.
FROM node:22.23.5-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS deps
WORKDIR /src
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts

FROM deps AS build
ENV NEXT_TELEMETRY_DISABLED=1
COPY . .
# public/ is optional in the repo; make it exist so the COPY below never fails.
RUN npm run build \
  && node deploy/container/build-bootstrap.mjs /out/bootstrap.mjs \
  && mkdir -p public

FROM node:22.23.5-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS runtime
RUN apk add --no-cache tini
WORKDIR /app
# HOSTNAME: Docker sets it to the container id, and the standalone server
# listens on $HOSTNAME, so bind every interface explicitly.
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    MIGRATIONS_FOLDER=/app/migrations
COPY --from=build --chown=root:root /src/.next/standalone ./
COPY --from=build --chown=root:root /src/.next/static ./.next/static
COPY --from=build --chown=root:root /src/public ./public
COPY --from=build --chown=root:root /out/bootstrap.mjs ./bootstrap.mjs
COPY --chown=root:root db/migrations ./migrations
COPY --chown=root:root deploy/container/peer-address.cjs ./peer-address.cjs
COPY --chown=root:root deploy/container/entrypoint.sh /usr/local/bin/steadum-entrypoint
# Code stays root-owned (read-only to the server); only Next's runtime cache
# (ISR / fetch cache) is writable.
RUN mkdir -p .next/cache && chown node:node .next/cache
# The release tag (vX.Y.Z) of an image built by the release workflow (REL-3);
# empty for other builds. Read by /api/v1/version. Declared last so the layers
# above are the same for every tag.
ARG RELEASE_TAG=""
ENV RELEASE_TAG=${RELEASE_TAG}
# The in-app changelog (CHANGELOG-1): the noted release tags, written by
# deploy/release/changelog.mjs into the build context "changelog" that every
# build passes (build-image.sh; prod-local.sh passes []). A build without that
# context fails: "changelog" is then read as an image name that does not exist.
COPY --from=changelog --chown=root:root changelog.json /app/changelog.json
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=6 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:3000/api/v1/health/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/steadum-entrypoint"]
