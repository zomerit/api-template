#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# smoke.sh — smoke-test the api-template before tagging a release
#
# What it checks:
#   1. API types are generated             (npm run api:generate)
#   2. TypeScript compiles with no errors  (npm run build)
#   3. Unit tests pass                     (npm test — vitest)
#   4. Dev server starts and responds      (GET /api/health + /api/version)
#
# Usage:
#   bash scripts/smoke.sh
#   PORT=3401 bash scripts/smoke.sh   # run on a custom port
# ---------------------------------------------------------------------------
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PORT="${PORT:-3401}"        # use 3401 so it never clashes with real server
HOST="http://localhost:${PORT}"
TIMEOUT=30                  # seconds to wait for the server to start
SERVER_PID=""

# ── helpers ────────────────────────────────────────────────────────────────

green()  { echo -e "\033[0;32m$*\033[0m"; }
red()    { echo -e "\033[0;31m$*\033[0m"; }
bold()   { echo -e "\033[1m$*\033[0m"; }

pass() { green "  ✓ $*"; }
fail() { red   "  ✗ $*"; }

cleanup() {
  if [[ -n "$SERVER_PID" ]]; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT

cd "$ROOT"

# ── step 1: generate API types ─────────────────────────────────────────────

bold "━━━ Step 1: Generate API types (api:generate) ━━━━━━━━━━━━━━━━━━━━━━━━"

if npm run api:generate --silent 2>&1; then
  # Stage the output: release-templates.sh commits what smoke staged before it tags, and a spec
  # change tagged without its regenerated src/generated/ ships the old validation (v2.107).
  git -C "$ROOT" add src/generated
  pass "API types generated"
else
  fail "api:generate failed"
  exit 1
fi

# ── step 2: typecheck + build ───────────────────────────────────────────────

bold ""
bold "━━━ Step 2: Build (typecheck + tsup) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

if npm run build --silent 2>&1; then
  pass "Build passed"
else
  fail "Build failed"
  exit 1
fi

# ── step 3: unit tests ──────────────────────────────────────────────────────

bold ""
bold "━━━ Step 3: Unit tests (vitest) ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

if npm test --silent 2>&1; then
  pass "Unit tests passed"
else
  fail "Unit tests failed"
  exit 1
fi

# ── step 4: start the dev server (no DB, no SSM) ───────────────────────────

bold ""
bold "━━━ Step 4: Start dev server (port ${PORT}) ━━━━━━━━━━━━━━━━━━━━━━━━━━━"

# Minimal env — enough for the server to boot without a real DB or AWS.
# We skip DATABASE_URL so the DB connection is skipped (create-app.ts checks for it).
env \
  NODE_ENV=test \
  PORT="$PORT" \
  PROJECT_NAME=template-check \
  TOKEN_SECRET=test-secret \
  HOME_PAGE_URL=http://localhost:5173 \
  HAS_SSM_PARAMS=false \
  AWS_REGION=us-east-1 \
  npx ts-node -r tsconfig-paths/register src/index.ts \
  >"$ROOT/.check-server.log" 2>&1 &

SERVER_PID=$!

# Poll /api/health until the server responds or we time out
echo "  Waiting for server…"
ELAPSED=0
until curl -sf "${HOST}/api/health" >/dev/null 2>&1; do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    fail "Server process exited early"
    echo ""
    echo "── server log ────────────────────────────────"
    cat "$ROOT/.check-server.log"
    rm -f "$ROOT/.check-server.log"
    exit 1
  fi
  if [[ $ELAPSED -ge $TIMEOUT ]]; then
    fail "Server did not start within ${TIMEOUT}s"
    echo ""
    echo "── server log ────────────────────────────────"
    cat "$ROOT/.check-server.log"
    rm -f "$ROOT/.check-server.log"
    exit 1
  fi
  sleep 1
  ELAPSED=$((ELAPSED + 1))
done

pass "Server is up (${ELAPSED}s)"

# ── step 5: hit the endpoints ───────────────────────────────────────────────

bold ""
bold "━━━ Step 5: Endpoint checks ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

# /api/health
HEALTH=$(curl -sf "${HOST}/api/health" 2>&1)
if echo "$HEALTH" | grep -q '"status"'; then
  pass "GET /api/health  →  $HEALTH"
else
  fail "GET /api/health returned unexpected response: $HEALTH"
  FAILED=1
fi

# /api/version
VERSION=$(curl -sf "${HOST}/api/version" 2>&1)
if echo "$VERSION" | grep -q '"version"'; then
  pass "GET /api/version →  $VERSION"
else
  fail "GET /api/version returned unexpected response: $VERSION"
  FAILED=1
fi

rm -f "$ROOT/.check-server.log"
kill "$SERVER_PID" 2>/dev/null || true
wait "$SERVER_PID" 2>/dev/null || true
SERVER_PID=""

# ── step 6: api tests on a database built from the migrations ──────────────
# test:api builds a fresh database from the platform's migrations and db/, checks it matches
# schema.ts, and runs the contract suite — the only step that applies a migration before a release
# ships it. It needs a Postgres whose role may CREATE DATABASE: the release passes its own.
# NODE_ENV=dev, as in a project: the suite signs in through the dev-only test-token route.

bold ""
bold "━━━ Step 6: API tests on a migrated database (test:api) ━━━━━━━━━━━━━━━━━"

if [[ -z "${SMOKE_DATABASE_URL:-}" ]]; then
  echo "  skipped — set SMOKE_DATABASE_URL to a Postgres whose role can CREATE DATABASE"
elif env \
  DATABASE_URL="$SMOKE_DATABASE_URL" \
  TEST_PORT=$((PORT + 1)) \
  NODE_ENV=dev \
  PROJECT_NAME=template-check \
  TOKEN_SECRET=test-secret \
  HOME_PAGE_URL=http://localhost:5173 \
  HAS_SSM_PARAMS=false \
  AWS_REGION=us-east-1 \
  bash scripts/test-api.sh 2>&1; then
  pass "Migrations build schema.ts and the api tests pass"
else
  fail "test:api failed"
  FAILED=1
fi

# ── done ───────────────────────────────────────────────────────────────────

bold ""
if [[ "${FAILED:-0}" == "1" ]]; then
  red "━━━ FAILED ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  exit 1
else
  green "━━━ ALL CHECKS PASSED ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  exit 0
fi
