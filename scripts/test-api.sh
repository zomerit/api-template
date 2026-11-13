#!/usr/bin/env bash
# api-layer test harness (RFC 0039 §7): fresh test database per run — create it, apply
# the schema from scratch, seed deterministic data, run the tests against a live api,
# always tear down. Invoked by `npm run test:api` (locally) and the platform's test-run
# job (which passes TEST_DB_SUFFIX / TEST_RESULTS_FILE / TEST_FILTER).
set -euo pipefail
cd "$(dirname "$0")/.."

# A database the caller names wins over .env. A server that keeps this project's database
# somewhere .env does not point (Sapilon's hosted test runs) hands it over this way, with the TLS
# setting that server needs in the URL's query.
GIVEN_DATABASE_URL="${DATABASE_URL:-}"
# A ready-made test database wins the same way. A server whose project role may not create
# databases (every hosted Build database: RFC 0147) makes the database itself, owned by that role,
# and gives its URL here; the script then creates nothing and drops that one on the way out.
GIVEN_TEST_DATABASE_URL="${TEST_DATABASE_URL:-}"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

if [ -n "$GIVEN_DATABASE_URL" ]; then
  DATABASE_URL="$GIVEN_DATABASE_URL"
fi
: "${DATABASE_URL:?DATABASE_URL is required}"
# Exported for scripts/check-rls: whether this run's login was handed over by a server (Sapilon's to
# fix when it bypasses row-level security) or comes from this checkout's own .env (the person's).
if [ -n "$GIVEN_DATABASE_URL" ]; then export TEST_DATABASE_GIVEN=1; fi

# The URL without its query, and the query on its own: the test database is the same server and
# the same role under another name, so whatever the query asks for (`?sslmode=…`) applies to it too.
# Dropping it left the api under test connecting unencrypted to a server that refuses that.
DATABASE_URL_BASE="${DATABASE_URL%%\?*}"
DATABASE_URL_QUERY=""
case "$DATABASE_URL" in
  *\?*) DATABASE_URL_QUERY="?${DATABASE_URL#*\?}" ;;
esac

# psql is libpq, which has no `sslmode=no-verify` — node-postgres's name for "encrypt, but do not
# check the certificate", and the form a deployed api's URL uses. libpq calls the same thing `require`.
psql_url() { printf '%s' "${1//sslmode=no-verify/sslmode=require}"; }

SUFFIX="${TEST_DB_SUFFIX:-$(date +%s)}"
# Scoped to the project's own database, because every project on a shared Postgres server can
# now create databases: two of them starting a local run in the same second would otherwise
# pick the same name, and the first to finish would drop the other's database mid-run.
DEV_DB_NAME="$(basename "$DATABASE_URL_BASE")"
# Postgres cuts a name at 63 bytes and says nothing. A long project database name (a hosted one is
# `dev_<project id>_<user id>`, 77 characters) used to push the suffix past that cut, so every run
# asked for the same name: two runs at once shared one database, and a database a killed run left
# behind failed every run after it. The suffix is what makes a run its own, so it is kept whole and
# the scope gives way — cut, and closed with a checksum of the full name, so two projects whose
# names start alike still get different ones.
MAX_DB_NAME=63
SAFE_SUFFIX="$(printf '%s' "$SUFFIX" | tr -c 'A-Za-z0-9_' '_' | cut -c1-24)"
SCOPE="$(printf '%s' "$DEV_DB_NAME" | tr -c 'A-Za-z0-9_' '_')"
MAX_SCOPE=$((MAX_DB_NAME - ${#SAFE_SUFFIX} - 6)) # "test_" and the "_" before the suffix
if [ "${#SCOPE}" -gt "$MAX_SCOPE" ]; then
  SCOPE_SUM="$(printf '%s' "$DEV_DB_NAME" | cksum | cut -d' ' -f1)"
  SCOPE="$(printf '%s' "$SCOPE" | cut -c1-$((MAX_SCOPE - ${#SCOPE_SUM} - 1)))_${SCOPE_SUM}"
fi
DB_NAME="test_${SCOPE}_${SAFE_SUFFIX}"
TEST_DATABASE_URL="${DATABASE_URL_BASE%/*}/${DB_NAME}${DATABASE_URL_QUERY}"
if [ -n "$GIVEN_TEST_DATABASE_URL" ]; then
  # The server made it: its name is the last segment of the path, without the query.
  TEST_DATABASE_URL="$GIVEN_TEST_DATABASE_URL"
  GIVEN_TEST_BASE="${GIVEN_TEST_DATABASE_URL%%\?*}"
  DB_NAME="${GIVEN_TEST_BASE##*/}"
fi
PORT="${TEST_PORT:-3901}"
BASE_URL="http://localhost:${PORT}"

# CREATE/DROP DATABASE run from the project's own database, never from `<server>/postgres`:
# a per-project role is granted CONNECT on its own database and nothing else, so it cannot
# open `postgres` at all. Skipped when the server gave us the test database.
if [ -z "$GIVEN_TEST_DATABASE_URL" ]; then
CREATE_LOG="$(mktemp)"
if ! psql "$(psql_url "$DATABASE_URL")" -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"$DB_NAME\"" 2>"$CREATE_LOG"; then
  cat "$CREATE_LOG" >&2
  rm -f "$CREATE_LOG"
  # Only a role that may not create databases is told to get CREATEDB: said for every failure, it
  # sent people to alter a role that was fine when the name was simply taken.
  CAN_CREATE="$(psql "$(psql_url "$DATABASE_URL")" -Atq \
    -c "SELECT rolcreatedb OR rolsuper FROM pg_roles WHERE rolname = current_user" 2>/dev/null || true)"
  if [ "$CAN_CREATE" = "f" ]; then
    ROLE="${DATABASE_URL#*://}"
    ROLE="${ROLE%%@*}"
    echo "could not create the test database — the role in DATABASE_URL needs CREATEDB:" >&2
    echo "  ALTER ROLE \"${ROLE%%:*}\" CREATEDB;" >&2
  else
    echo "could not create the test database \"$DB_NAME\" — the reason is the error above." >&2
  fi
  exit 1
fi
rm -f "$CREATE_LOG"
fi

SERVER_PID=""
SERVER_LOG="$(mktemp)"
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  rm -f "$SERVER_LOG"
  psql "$(psql_url "$DATABASE_URL")" -q -c "DROP DATABASE IF EXISTS \"$DB_NAME\" WITH (FORCE)" || true
}
trap cleanup EXIT

# Every uuid key defaults to gen_uuid_v7(), which lives in the database rather than in a
# migration — a brand-new database has to be given it before the schema will build.
psql "$(psql_url "$TEST_DATABASE_URL")" -v ON_ERROR_STOP=1 -q <<'SQL'
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE OR REPLACE FUNCTION public.gen_uuid_v7()
RETURNS uuid LANGUAGE sql VOLATILE AS $$
  WITH value AS (
    SELECT
      floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint AS unix_ms,
      gen_random_bytes(10) AS random_bytes
  )
  SELECT encode(
    substring(int8send(unix_ms) FROM 3 FOR 6) ||
    set_byte(substring(random_bytes FROM 1 FOR 1), 0, (get_byte(random_bytes, 0) & 15) | 112) ||
    substring(random_bytes FROM 2 FOR 1) ||
    set_byte(substring(random_bytes FROM 3 FOR 1), 0, (get_byte(random_bytes, 2) & 63) | 128) ||
    substring(random_bytes FROM 4 FOR 7),
    'hex'
  )::uuid
  FROM value;
$$;
SQL

# Schema from scratch, built the way every server builds it (src/_internal/scripts/migrate.ts): the
# platform's own migrations (src/_internal/db/) first, then the app's (db/), file by file in name
# order. A migration that fails on a fresh database fails here, rather than on the next new server
# or at publish.
DATABASE_URL="$TEST_DATABASE_URL" npx tsx src/_internal/scripts/migrate.ts

# Row-level security only means something if the login the run uses is subject to it, and the app
# owns its tables: stop with a sentence when it is not, rather than let an isolation test pass or
# fail for a reason nobody can see (src/_internal/scripts/check-rls.ts).
DATABASE_URL="$TEST_DATABASE_URL" npx tsx src/_internal/scripts/check-rls.ts

# Then schema.ts is pushed over it (with the platform tables — the config `db:deploy` uses). Built
# from the migrations, the database should already match, so the push must find nothing to do:
# anything it changes is something schema.ts declares that the migrations never build, and the
# servers would run without it.
#
# `drizzle-kit push` exits 0 even when it fails to apply anything, so its exit status proves
# nothing: its output is what is checked. And some of what it prints is not a difference at all —
# it re-sets an array column's `default([])` on every run — so it runs twice: a statement the
# second push repeats never converges and is ignored; one only the first push needed is real.
PUSH_CONFIG=src/_internal/db/drizzle.config.ts
PUSH_LOG="$(mktemp)"
PUSH_AGAIN_LOG="$(mktemp)"
DRIFT="$(mktemp)"
push_schema() {
  DATABASE_URL="$TEST_DATABASE_URL" npx drizzle-kit push --force --verbose --config "$PUSH_CONFIG" 2>&1 |
    sed -e 's/\x1b\[[0-9;]*[A-Za-z]//g' | grep -vE '^\[.\] Pulling schema|^Reading config|^Using .* driver' || true
}
push_statements() { grep -E '^(ALTER|CREATE|DROP|COMMENT|TRUNCATE|INSERT|UPDATE|DELETE) ' "$1" || true; }
push_schema >"$PUSH_LOG"
if ! grep -q 'No changes detected' "$PUSH_LOG"; then
  if ! grep -q 'Changes applied' "$PUSH_LOG"; then
    cat "$PUSH_LOG" >&2
    rm -f "$PUSH_LOG" "$PUSH_AGAIN_LOG" "$DRIFT"
    echo "" >&2
    echo "Could not compare src/db/schema.ts with the database the migrations built (push output above)." >&2
    echo "A prompt there means schema.ts renames something no migration renames — write that migration." >&2
    exit 1
  fi
  push_schema >"$PUSH_AGAIN_LOG"
  push_statements "$PUSH_LOG" | grep -vxF -f <(push_statements "$PUSH_AGAIN_LOG") >"$DRIFT" || true
  if [ -s "$DRIFT" ]; then
    cat "$DRIFT" >&2
    rm -f "$PUSH_LOG" "$PUSH_AGAIN_LOG" "$DRIFT"
    echo "" >&2
    echo "The migrations in db/ do not build what src/db/schema.ts declares (above: what it took to make" >&2
    echo "them match). Every server is built from the migrations, so it would run without that change." >&2
    echo "Run \`npm run db:generate\` (or write the migration by hand, then \`npm run db:snapshot\`)." >&2
    exit 1
  fi
fi
rm -f "$PUSH_LOG" "$PUSH_AGAIN_LOG" "$DRIFT"

# Deterministic seed data (extend scripts/seed-test.ts alongside new tests).
DATABASE_URL="$TEST_DATABASE_URL" npx tsx --tsconfig tsconfig.json scripts/seed-test.ts

# ts-node + tsconfig-paths, matching scripts/smoke.sh — not tsx, which does not resolve the
# `@/` and `@internal/` aliases through the barrels the entrypoint imports: `startServer`
# arrives undefined, the api never listens, and the run fails as "api did not start".
DATABASE_URL="$TEST_DATABASE_URL" PORT="$PORT" \
  npx ts-node -r tsconfig-paths/register src/index.ts >"$SERVER_LOG" 2>&1 &
SERVER_PID=$!

for _ in $(seq 1 60); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE_URL/" || true)
  [ "$code" != "000" ] && break
  sleep 1
done
if [ "${code:-000}" = "000" ]; then
  cat "$SERVER_LOG" >&2
  echo "api did not start on $BASE_URL" >&2
  exit 1
fi

# vitest.api.config.ts owns which files are contract suites — the unit config (`npm test`)
# excludes them. --passWithNoTests: a freshly bootstrapped project has no api tests yet, and
# vitest otherwise exits 1 on an empty match — reporting the whole layer as broken rather than as
# having no tests. TEST_FILTER is a path substring that narrows the run to one feature.
VITEST_ARGS=(--config vitest.api.config.ts --passWithNoTests)
if [ -n "${TEST_FILTER:-}" ]; then
  VITEST_ARGS+=("$TEST_FILTER")
fi
if [ -n "${TEST_RESULTS_FILE:-}" ]; then
  VITEST_ARGS+=(--reporter=json "--outputFile=${TEST_RESULTS_FILE}")
fi

# A contract test only sees the status code — "expected 500 to be 200". Why the api answered
# 500 (the stack trace, the failed query) is in the api's own log, which the cleanup trap deletes
# with the run. So this prints the server output behind every 5xx: the lines the api logged since
# the request before it, which is where a handler's error lands. Suites run in parallel, so a
# block can carry a neighbour's line — it is evidence to read, not an exact attribution.
server_errors() {
  awk '
    / \[(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\] [^ ]+ [0-9-]+ - / {
      if ($0 ~ / \[[A-Z]+\] [^ ]+ 5[0-9][0-9] - /) printf "%s%s\n\n", buf, $0
      buf = ""
      next
    }
    { buf = buf $0 "\n" }
  ' "$SERVER_LOG"
}

# Capped: the report above is the primary output, and an api failing every request would
# otherwise bury it.
MAX_SERVER_ERROR_BYTES=12000

STATUS=0
TEST_BASE_URL="$BASE_URL" DATABASE_URL="$TEST_DATABASE_URL" npx vitest run "${VITEST_ARGS[@]}" || STATUS=$?

if [ "$STATUS" -ne 0 ]; then
  echo ""
  ERRORS="$(server_errors | head -c "$MAX_SERVER_ERROR_BYTES" || true)"
  if [ -n "$ERRORS" ]; then
    echo "▶ api server output behind the 5xx responses in this run:"
    printf '%s\n' "$ERRORS"
  elif grep -qE ' \[[A-Z]+\] [^ ]+ [0-9-]+ - ' "$SERVER_LOG"; then
    echo "▶ The api answered no request with a 5xx in this run — the failures are in what the tests expect, not a server error."
  else
    # Request lines are logged at debug level, i.e. only with NODE_ENV=dev; without them there is
    # nothing to pair errors with, so fall back to everything the api logged at error level.
    echo "▶ api server errors logged during this run:"
    grep -E -A 3 '^error:' "$SERVER_LOG" | head -c "$MAX_SERVER_ERROR_BYTES" || echo "(none)"
  fi
fi

exit "$STATUS"
