#!/usr/bin/env bash
# api-layer test harness (RFC 0039 §7): fresh test database per run — create it, apply
# the schema from scratch, seed deterministic data, run the tests against a live api,
# always tear down. Invoked by `npm run test:api` (locally) and the platform's test-run
# job (which passes TEST_DB_SUFFIX / TEST_RESULTS_FILE / TEST_FILTER).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

: "${DATABASE_URL:?DATABASE_URL is required}"

SUFFIX="${TEST_DB_SUFFIX:-$(date +%s)}"
DB_NAME="test_${SUFFIX}"
TEST_DATABASE_URL="${DATABASE_URL%/*}/${DB_NAME}"
PORT="${TEST_PORT:-3901}"
BASE_URL="http://localhost:${PORT}"

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -q -c "CREATE DATABASE \"$DB_NAME\""

SERVER_PID=""
cleanup() {
  if [ -n "$SERVER_PID" ]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
  psql "$DATABASE_URL" -q -c "DROP DATABASE IF EXISTS \"$DB_NAME\" WITH (FORCE)" || true
}
trap cleanup EXIT

# Schema from scratch — this doubles as the "migrations build the schema" check.
DATABASE_URL="$TEST_DATABASE_URL" npx drizzle-kit push --force --config src/db/drizzle.config.ts >/dev/null

# Deterministic seed data (extend scripts/seed-test.ts alongside new tests).
DATABASE_URL="$TEST_DATABASE_URL" npx tsx --tsconfig tsconfig.json scripts/seed-test.ts

DATABASE_URL="$TEST_DATABASE_URL" PORT="$PORT" npx tsx --tsconfig tsconfig.json src/index.ts &
SERVER_PID=$!

for _ in $(seq 1 60); do
  code=$(curl -s -o /dev/null -w '%{http_code}' "$BASE_URL/" || true)
  [ "$code" != "000" ] && break
  sleep 1
done
if [ "${code:-000}" = "000" ]; then
  echo "api did not start on $BASE_URL" >&2
  exit 1
fi

VITEST_ARGS=("${TEST_FILTER:-/tests/}")
if [ -n "${TEST_RESULTS_FILE:-}" ]; then
  VITEST_ARGS+=(--reporter=json "--outputFile=${TEST_RESULTS_FILE}")
fi

TEST_BASE_URL="$BASE_URL" DATABASE_URL="$TEST_DATABASE_URL" npx vitest run "${VITEST_ARGS[@]}"
