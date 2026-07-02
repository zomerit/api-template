#!/usr/bin/env bash
set -a && source .env && set +a
npx drizzle-kit "$@" --config src/db/drizzle.config.ts
