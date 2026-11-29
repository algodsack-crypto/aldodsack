#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."

required=(
  README.md
  docs/architecture.md
  docs/database-and-rls.md
  docs/development.md
  docs/security.md
  docs/release-and-update.md
  docs/backup-recovery.md
  docs/troubleshooting.md
  docs/integrations/marketplaces.md
  docs/usuario/manual-completo.md
  docs/completion-matrix.md
  supabase/seed.sql
)

for file in "${required[@]}"; do
  test -s "$file" || { echo "Missing handoff document: $file" >&2; exit 1; }
done

node <<'JS'
import fs from 'node:fs';
import path from 'node:path';

const config = JSON.parse(fs.readFileSync('supabase/config.jsonc', 'utf8'));
if (config.db?.seed?.enabled !== false || config.db?.seed?.sql_paths?.[0] !== './seed.sql') {
  throw new Error('Demo seed must be registered but disabled until explicitly authorized');
}

const markdown = [];
function collect(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const target = path.join(directory, entry.name);
    if (entry.isDirectory()) collect(target);
    else if (entry.name.endsWith('.md')) markdown.push(target);
  }
}
markdown.push('README.md');
collect('docs');

for (const file of markdown) {
  const body = fs.readFileSync(file, 'utf8');
  for (const match of body.matchAll(/\[[^\]]+\]\(([^)]+)\)/g)) {
    const link = match[1].split('#')[0];
    if (!link || /^(?:https?:|mailto:)/.test(link)) continue;
    const resolved = path.resolve(path.dirname(file), decodeURIComponent(link));
    if (!fs.existsSync(resolved)) throw new Error(`${file}: broken local link ${match[1]}`);
  }
}

const matrix = fs.readFileSync('docs/completion-matrix.md', 'utf8');
for (let section = 1; section <= 20; section += 1) {
  if (!new RegExp(`\\| ${section} \\|`).test(matrix)) throw new Error(`Completion matrix missing section ${section}`);
}
for (const marker of ['Code-complete', 'External activation', 'Shopee', 'not executed']) {
  if (!matrix.includes(marker)) throw new Error(`Completion matrix missing marker: ${marker}`);
}

const seed = fs.readFileSync('supabase/seed.sql', 'utf8');
for (const marker of ['administrator', 'manager', 'operator', 'viewer', 'on conflict', 'sync_jobs',
  'aldodsack.demo_seed', 'demo.seed.marker', 'rollback']) {
  if (!seed.toLowerCase().includes(marker)) throw new Error(`Seed missing marker: ${marker}`);
}

const operations = [
  fs.readFileSync('docs/development.md', 'utf8'),
  fs.readFileSync('docs/security.md', 'utf8'),
  fs.readFileSync('docs/integrations/marketplaces.md', 'utf8'),
  fs.readFileSync('docs/release-and-update.md', 'utf8'),
].join('\n');
for (const secret of [
  'SUPABASE_DB_URL', 'ML_CLIENT_ID', 'ML_CLIENT_SECRET', 'ML_REDIRECT_URI', 'ML_ENCRYPTION_KEY',
  'ML_WORKER_KEY', 'MP_CLIENT_ID', 'MP_CLIENT_SECRET', 'MP_REDIRECT_URI', 'MP_ENCRYPTION_KEY',
  'MP_WEBHOOK_SECRET', 'SYNC_SCHEDULER_KEY', 'SHOPEE_PARTNER_ID', 'SHOPEE_PARTNER_KEY',
  'SHOPEE_REDIRECT_URI', 'SHOPEE_PUSH_SECRET', 'SUPABASE_ACCESS_TOKEN', 'SUPABASE_DB_PASSWORD',
  'SUPABASE_SERVICE_ROLE_KEY', 'TAURI_UPDATER_PUBLIC_KEY', 'TAURI_SIGNING_PRIVATE_KEY',
  'TAURI_SIGNING_PRIVATE_KEY_PASSWORD',
]) {
  if (!operations.includes(secret)) throw new Error(`Operations docs missing secret: ${secret}`);
}
for (const statement of ['never print', 'same ML_WORKER_KEY', 'automatically rotates', 'external gate']) {
  if (!operations.toLowerCase().includes(statement.toLowerCase())) {
    throw new Error(`Operations docs missing safety statement: ${statement}`);
  }
}
JS

echo "Task 11 documentation contract: PASS"
