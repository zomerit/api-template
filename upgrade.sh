#!/usr/bin/env bash
# upgrade.sh — sync a workspace folder from a template via recorded-base 3-way merge.
# Usage: ./upgrade.sh <target-dir> <template-clone> <new-ref>
# Example: ./upgrade.sh api/ ~/templates/api-template v1.1
set -euo pipefail

TARGET="$1"     # workspace folder to upgrade, e.g. ./api
TEMPLATE="$2"   # local clone of the template repo (read-only)
NEW="$3"        # new tag or SHA to upgrade to, e.g. v1.1

BASE_FILE="$TARGET/.base-version"
[[ -f "$BASE_FILE" ]] || { echo "Missing $BASE_FILE — was this folder bootstrapped from the template?"; exit 1; }
OLD="$(cat "$BASE_FILE")"
IGNORE_FILE="$TARGET/.templateignore"

is_ignored() {
  [[ -f "$IGNORE_FILE" ]] || return 1
  while IFS= read -r p; do [[ -n "$p" && "$1" == $p ]] && return 0; done < "$IGNORE_FILE"
  return 1
}

git -C "$TEMPLATE" fetch --tags --quiet || true

git -C "$TEMPLATE" diff --name-status "$OLD" "$NEW" | while IFS=$'\t' read -r status f rest; do
  # renames (Rxx old new): treat as delete-old + add-new
  if [[ "$status" == R* ]]; then rm -f "$TARGET/$f"; f="$rest"; status="A"; fi
  is_ignored "$f" && continue

  # _internal: always take the template's version wholesale (never merged)
  if [[ "$f" == src/_internal/* || "$f" == _internal/* ]]; then
    if [[ "$status" == "D" ]]; then rm -f "$TARGET/$f"
    else mkdir -p "$TARGET/$(dirname "$f")"; git -C "$TEMPLATE" show "$NEW:$f" > "$TARGET/$f"; fi
    continue
  fi

  case "$status" in
    D) rm -f "$TARGET/$f" 2>/dev/null || true ;;
    A) mkdir -p "$TARGET/$(dirname "$f")"
       [[ -e "$TARGET/$f" ]] || git -C "$TEMPLATE" show "$NEW:$f" > "$TARGET/$f" ;;
    M|T) # binaries show '-' in numstat; take theirs instead of merging
       if git -C "$TEMPLATE" diff --numstat "$OLD" "$NEW" -- "$f" | grep -q '^-'; then
         git -C "$TEMPLATE" show "$NEW:$f" > "$TARGET/$f"; continue
       fi
       base=$(mktemp); theirs=$(mktemp)
       git -C "$TEMPLATE" show "$OLD:$f" > "$base"   2>/dev/null || :
       git -C "$TEMPLATE" show "$NEW:$f" > "$theirs" 2>/dev/null || :
       if [[ ! -e "$TARGET/$f" ]]; then cp "$theirs" "$TARGET/$f"
       else git merge-file "$TARGET/$f" "$base" "$theirs" || echo "CONFLICT: $f"; fi
       rm -f "$base" "$theirs" ;;
  esac
done

echo "$NEW" > "$BASE_FILE"
echo "Done. Resolve any 'CONFLICT:' lines above, then commit."
