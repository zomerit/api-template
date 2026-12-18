#!/usr/bin/env bash
# bootstrap.sh — install this template into a workspace folder.
# Usage: ./bootstrap.sh <target-dir>
# Example: ./bootstrap.sh ~/my-project/api
set -euo pipefail

TARGET="${1:?Usage: $0 <target-dir>}"
TMPL="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
VERSION="$(git -C "$TMPL" describe --tags --exact-match 2>/dev/null || git -C "$TMPL" describe --tags --abbrev=0 2>/dev/null || git -C "$TMPL" rev-parse --short HEAD)"

mkdir -p "$TARGET"

# Build exclusion list from .templateignore (glob patterns, one per line, # comments allowed)
IGNORE_PATTERNS=()
if [[ -f "$TMPL/.templateignore" ]]; then
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^#|^$ ]] && continue
    IGNORE_PATTERNS+=("$line")
  done < "$TMPL/.templateignore"
fi

is_ignored() {
  local f="$1"
  for pat in "${IGNORE_PATTERNS[@]}"; do
    # shellcheck disable=SC2254
    case "$f" in $pat) return 0 ;; esac
  done
  return 1
}

git -C "$TMPL" ls-files | while IFS= read -r f; do
  case "$f" in
    bootstrap.sh|.templateignore|.base-version|LICENSE|CONTRIBUTING.md|SECURITY.md|CODE_OF_CONDUCT.md|README.md|.gitignore) continue ;;
  esac
  is_ignored "$f" && continue
  mkdir -p "$TARGET/$(dirname "$f")"
  cp "$TMPL/$f" "$TARGET/$f"
done

# Create .env from the sample if it doesn't already exist, pointing the default local
# DATABASE_URL at a per-project role + database named after the project key (the bootstrap
# folder name, e.g. my-app-a1b2c3d4). Override the derived key by exporting PROJECT_KEY.
if [[ ! -f "$TARGET/.env" && -f "$TMPL/.env.sample" ]]; then
  cp "$TMPL/.env.sample" "$TARGET/.env"
  PROJECT_KEY="${PROJECT_KEY:-$(basename "$(cd "$TARGET/.." && pwd)")}"
  if [[ -n "$PROJECT_KEY" && "$PROJECT_KEY" != "/" ]]; then
    # Rewrite both the role and the database in postgresql://app:123@host:port/app.
    sed -i.bak -E "s#(DATABASE_URL=postgresql://)app(:[^@]*@[^/]*/)app#\1${PROJECT_KEY}\2${PROJECT_KEY}#" "$TARGET/.env"
    rm -f "$TARGET/.env.bak"
  fi
fi

# Record version so upgrade.sh can diff from this point
echo "$VERSION" > "$TARGET/.base-version"

echo "Bootstrapped api/ (base: $VERSION)"
