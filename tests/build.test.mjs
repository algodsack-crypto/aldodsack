// @vitest-environment node
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

function checkBuild(key, check) {
  const temp = mkdtempSync(join(tmpdir(), 'aldodsack-build-'));
  const outDir = join(temp, 'dist');
  try {
    const result = spawnSync(process.execPath, [
      'node_modules/vite/bin/vite.js', 'build', '--outDir', outDir,
    ], {
      encoding: 'utf8',
      env: {
        ...process.env,
        VITE_SUPABASE_URL: 'https://hjtdappsrhbxgjzeexdd.supabase.co',
        VITE_SUPABASE_PUBLISHABLE_KEY: key,
      },
      timeout: 15_000,
    });
    if (result.error) throw result.error;
    check(result, outDir);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

it('rejects a privileged Supabase key before emitting assets', () => {
  const key = 'sb_secret_synthetic_build_fixture';
  checkBuild(key, ({ status, stderr, stdout }, outDir) => {
    const assets = join(outDir, 'assets');
    const leaked = existsSync(assets) && readdirSync(assets).some((file) =>
      readFileSync(join(assets, file), 'utf8').includes(key),
    );
    expect(leaked, 'The synthetic privileged key appeared in a build asset').toBe(false);
    expect(status).toBe(1);
    expect(stderr).toContain('VITE_SUPABASE_PUBLISHABLE_KEY');
    expect(stderr + stdout).not.toContain(key);
    expect(existsSync(outDir)).toBe(false);
  });
}, 20_000);

it('builds with a publishable Supabase key', () => {
  const key = 'sb_publishable_synthetic_build_fixture';
  checkBuild(key, ({ status, stderr }, outDir) => {
    expect(status, stderr).toBe(0);
    const assets = join(outDir, 'assets');
    expect(readdirSync(assets).some((file) =>
      readFileSync(join(assets, file), 'utf8').includes(key),
    )).toBe(true);
  });
}, 20_000);
