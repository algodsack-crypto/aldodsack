#!/usr/bin/env bash
# Exercise the production database runner with disabled assertions in a disposable copy.
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
mkdir -p "$root/tests/foundation" "$root/supabase/tests"
cp tests/foundation/database.sh "$root/tests/foundation"
ln -s "$PWD/supabase/migrations" "$root/supabase/migrations"
suite="$root/supabase/tests/inventory.sql"
for fixture in empty commented incomplete; do
  case "$fixture" in
    empty) : >"$suite" ;;
    commented) echo '-- select plan(21);' >"$suite" ;;
    incomplete) echo "select '1..2'; select 'ok 1';" >"$suite" ;;
  esac
  if bash "$root/tests/foundation/database.sh" >"$root/log" 2>&1; then
    echo "Accepted $fixture TAP suite" >&2
    exit 1
  fi
  case "$fixture" in
    incomplete) expected='planned 2 tests but ran 1' ;;
    *) expected='Missing positive TAP plan: supabase/tests/inventory.sql' ;;
  esac
  grep -F "$expected" "$root/log" || { cat "$root/log"; exit 1; }
done
