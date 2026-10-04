#!/usr/bin/env bash
set -a && source .env && set +a
# `push` and `studio` compare against a live database, so they also need the platform's own tables
# (src/_internal/db/); `generate`, `pull` and the rest use the app's config alone.
CONFIG=src/db/drizzle.config.ts
case "${1:-}" in
  push|studio) [[ -f src/_internal/db/drizzle.config.ts ]] && CONFIG=src/_internal/db/drizzle.config.ts ;;
esac
npx drizzle-kit "$@" --config "$CONFIG"
