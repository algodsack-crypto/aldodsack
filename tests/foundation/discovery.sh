#!/usr/bin/env bash
# Exercise bare npm test with only conventionally named probes in a scratch project.
set -euo pipefail
cd "$(dirname "$0")/../.."
root=$(mktemp -d)
trap 'rm -rf "$root"' EXIT
cp package.json vite.config.ts "$root"
ln -s "$PWD/node_modules" "$root/node_modules"
cd "$root"
mkdir -p src supabase/functions/other-handler
for kind in test spec; do
  cat > "src/probe.$kind.ts" <<TS
import { it } from 'vitest';
import { writeFileSync } from 'node:fs';
it('discovers $kind', () => writeFileSync('found-$kind', 'yes'));
TS
done
cat > supabase/functions/other-handler/probe.test.mjs <<'JS'
import test from 'node:test';
import { writeFileSync } from 'node:fs';
test('discovers another handler', () => writeFileSync('found-node', 'yes'));
JS
npm test
for kind in test spec node; do test -f "found-$kind"; done
