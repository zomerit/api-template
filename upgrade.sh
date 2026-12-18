#!/usr/bin/env bash
# upgrade.sh — sync a workspace folder from a template via recorded-base 3-way merge.
# Usage: ./upgrade.sh <target-dir> <template-clone> <new-ref>
# Example: ./upgrade.sh api/ ~/templates/api-template v1.1
#
# Never replaces or deletes a file the project changed since OLD: text is 3-way merged, and a
# changed binary, or a changed file the template deletes, stays as it is — printed as `KEPT: <path>`.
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

# True while the project's file is byte-for-byte what the template shipped at OLD — the only
# state in which the template may replace or delete it. Anything else is the project's own work
# (an icon made on the Icons page, a rewritten manifest): it is kept and printed as `KEPT: <path>`.
# `--no-filters` hashes the bytes on disk, not what the project's LFS/eol filters would store.
# Usage: is_pristine <path in the project> [<path at OLD>, when the template renamed it]
is_pristine() {
  [[ -f "$TARGET/$1" ]] || return 1
  local shipped
  shipped="$(git -C "$TEMPLATE" rev-parse --verify --quiet "$OLD:${2:-$1}")" || return 1
  [[ "$(git hash-object --no-filters "$TARGET/$1")" == "$shipped" ]]
}

git -C "$TEMPLATE" fetch --tags --quiet || true

git -C "$TEMPLATE" diff --name-status "$OLD" "$NEW" | while IFS=$'\t' read -r status f rest; do
  from="$f"
  # renames (Rxx old new): an untouched file just moves; one the project changed moves with
  # the rename and takes the template's edit as a merge at its new path
  if [[ "$status" == R* ]]; then
    f="$rest"; status="A"
    if is_ignored "$from"; then :
    elif [[ "$from" == src/_internal/* || "$from" == _internal/* ]] || is_pristine "$from"; then rm -f "$TARGET/$from"
    elif [[ -e "$TARGET/$from" && ! -e "$TARGET/$f" ]]; then
      mkdir -p "$TARGET/$(dirname "$f")"; mv "$TARGET/$from" "$TARGET/$f"; status="M"
    elif [[ -e "$TARGET/$from" ]]; then echo "KEPT: $from"
    fi
  fi
  is_ignored "$f" && continue
  # Repo-meta files belong to the template repo, not to the projects made from it:
  # a project has its own licence, and the template's contributor docs do not apply to it.
  case "$f" in
    LICENSE|CONTRIBUTING.md|SECURITY.md|CODE_OF_CONDUCT.md) continue ;;
  esac

  # _internal: always take the template's version wholesale (never merged)
  if [[ "$f" == src/_internal/* || "$f" == _internal/* ]]; then
    if [[ "$status" == "D" ]]; then rm -f "$TARGET/$f"
    else mkdir -p "$TARGET/$(dirname "$f")"; git -C "$TEMPLATE" show "$NEW:$f" > "$TARGET/$f"; fi
    continue
  fi

  case "$status" in
    D) if is_pristine "$f"; then rm -f "$TARGET/$f"
       elif [[ -e "$TARGET/$f" ]]; then echo "KEPT: $f"; fi ;;
    A) mkdir -p "$TARGET/$(dirname "$f")"
       [[ -e "$TARGET/$f" ]] || git -C "$TEMPLATE" show "$NEW:$f" > "$TARGET/$f" ;;
    M|T) # binaries show '-' in numstat and can't be merged: the template's copy replaces only its own
       if git -C "$TEMPLATE" diff --numstat "$OLD" "$NEW" -- "$f" | grep -q '^-'; then
         if [[ ! -e "$TARGET/$f" ]] || is_pristine "$f" "$from"; then git -C "$TEMPLATE" show "$NEW:$f" > "$TARGET/$f"
         else echo "KEPT: $f"; fi
         continue
       fi
       base=$(mktemp); theirs=$(mktemp)
       git -C "$TEMPLATE" show "$OLD:$from" > "$base" 2>/dev/null || :
       git -C "$TEMPLATE" show "$NEW:$f" > "$theirs" 2>/dev/null || :
       if [[ ! -e "$TARGET/$f" ]]; then cp "$theirs" "$TARGET/$f"
       else git merge-file "$TARGET/$f" "$base" "$theirs" || echo "CONFLICT: $f"; fi
       rm -f "$base" "$theirs" ;;
  esac
done

echo "$NEW" > "$BASE_FILE"
echo "Done. Resolve any 'CONFLICT:' lines above, then commit."
