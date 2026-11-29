#!/bin/sh
# Runs under tini as the non-root `node` user. The schema and the catalog seed
# are applied before the server starts, so a container that is serving always
# has the schema its code expects; a failed bootstrap exits non-zero and the
# server never starts.
#
# bootstrap.mjs connects with BOOTSTRAP_DATABASE_URL (the superuser) and keeps
# the DML-only app role of DATABASE_URL current (SEC-3). The server is started
# without BOOTSTRAP_DATABASE_URL in its environment, so the app process only
# ever holds the app role's credentials.
set -eu

node /app/bootstrap.mjs
unset BOOTSTRAP_DATABASE_URL
# peer-address.cjs hands the TCP peer address to the app (client-ip.ts).
exec node --require /app/peer-address.cjs /app/server.js
