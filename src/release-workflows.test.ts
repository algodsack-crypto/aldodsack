// @vitest-environment node
// Node is available in this test environment. The frontend toolchain omits @types/node.
// @ts-ignore
import { spawnSync } from 'node:child_process';
// @ts-ignore
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
// @ts-ignore
import { tmpdir } from 'node:os';
// @ts-ignore
import { join } from 'node:path';
// @ts-ignore
import process from 'node:process';
// @ts-ignore
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const workflows = import.meta.glob<string>('../.github/workflows/*.yml', {
  eager: true,
  import: 'default',
  query: '?raw',
});
function readWorkflow(name: string) {
  return (workflows[`../.github/workflows/${name}.yml`] ?? '').replace(/\r\n/g, '\n');
}

const backend = readWorkflow('deploy-backend');
const release = readWorkflow('release-windows');
const checks = readWorkflow('check');
const repository = fileURLToPath(new URL('../', import.meta.url));
const verifier = join(repository, 'scripts/verify-edge-functions.mjs');
const deployBackend = join(repository, 'scripts/deploy-backend.sh');
const rotateScheduler = join(repository, 'scripts/rotate-sync-scheduler.sh');
const deployScript = readFileSync(deployBackend, 'utf8');
const releasePolicyMigration = readFileSync(join(repository, 'supabase', 'migrations', '20261129232215_desktop_release_policy.sql'), 'utf8');
const temporaryProjects: string[] = [];

function runInventory(project: string) {
  return spawnSync('node', [verifier, '--list'], { cwd: project, encoding: 'utf8' });
}

function newProject() {
  const project = mkdtempSync(join(tmpdir(), 'edge-inventory-'));
  temporaryProjects.push(project);
  mkdirSync(join(project, 'supabase', 'functions'), { recursive: true });
  return project;
}

function addFunction(project: string, name: string, entrypoint?: string) {
  const directory = join(project, 'supabase', 'functions', name);
  mkdirSync(directory);
  if (entrypoint) writeFileSync(join(directory, entrypoint), 'export {};\n');
}

function command(command: string, args: string[], cwd: string) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
}

function commit(project: string, message: string) {
  command('git', ['add', '.'], project);
  command('git', ['commit', '-m', message], project);
  command('git', ['push', 'origin', 'main'], project);
  return command('git', ['rev-parse', 'HEAD'], project);
}

function newDeploymentProject() {
  const fixture = newProject();
  const origin = join(fixture, 'origin.git');
  const project = join(fixture, 'project');
  mkdirSync(project);
  command('git', ['init', '--bare', '--initial-branch=main', origin], fixture);
  command('git', ['init', '--initial-branch=main'], project);
  command('git', ['config', 'user.name', 'Workflow test'], project);
  command('git', ['config', 'user.email', 'workflow@example.test'], project);
  command('git', ['remote', 'add', 'origin', origin], project);
  writeFileSync(join(project, 'README.md'), 'initial\n');
  mkdirSync(join(project,'scripts'));
  writeFileSync(join(project,'scripts','rotate-sync-scheduler.sh'),
    readFileSync(join(repository,'scripts','rotate-sync-scheduler.sh'),'utf8'));
  const initial = commit(project, 'initial');

  const bin = join(fixture, 'bin');
  mkdirSync(bin);
  const calls = join(fixture, 'supabase-calls');
  writeFileSync(calls, '');
  writeFileSync(join(bin, 'node'), '#!/usr/bin/env bash\nprintf \'inventory-command\\n\'\n');
  writeFileSync(join(bin, 'npm'), '#!/usr/bin/env bash\nprintf \'%s\\n\' "$*" >> "$SUPABASE_CALLS"\n');
  writeFileSync(join(bin, 'gh'), '#!/usr/bin/env bash\ngit rev-parse refs/remotes/origin/main\n');
  writeFileSync(join(bin, 'openssl'), '#!/usr/bin/env bash\nprintf \'%064d\\n\' 0\n');
  writeFileSync(join(bin, 'curl'), `#!/usr/bin/env bash
set -euo pipefail
test "$1" = --config
url=$(sed -n 's/^url = "\\(.*\\)"$/\\1/p' "$2")
test -n "$url"
printf 'curl %s\\n' "$url" >> "$SUPABASE_CALLS"
`);
  copyFileSync(rotateScheduler, join(project, 'scripts', 'rotate-sync-scheduler.sh'));
  chmodSync(join(bin, 'node'), 0o755);
  chmodSync(join(bin, 'npm'), 0o755);
  chmodSync(join(bin, 'gh'), 0o755);
  chmodSync(join(bin, 'openssl'), 0o755);
  chmodSync(join(bin, 'curl'), 0o755);
  return { fixture, project, initial, calls, bin };
}

function runDeployment(
  setup: ReturnType<typeof newDeploymentProject>,
  before: string,
  sha: string,
) {
  return spawnSync('bash', [deployBackend], {
    cwd: setup.project,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: `${setup.bin}:${process.env.PATH}`,
      DEPLOY_ENVIRONMENT: 'production',
      GITHUB_EVENT_NAME: 'push',
      GITHUB_REPOSITORY: 'example/erp',
      GITHUB_SHA: sha,
      GH_TOKEN: 'test-github-token',
      PUSH_BEFORE_SHA: before,
      PRODUCTION_SUPABASE_PROJECT_REF: 'hjtdappsrhbxgjzeexdd',
      STAGING_SUPABASE_PROJECT_REF: 'abcdefghijklmnopqrst',
      SUPABASE_ACCESS_TOKEN: 'test-token',
      SUPABASE_DB_PASSWORD: 'test-password',
      SUPABASE_CALLS: setup.calls,
    },
  });
}

function normalizedDeploymentCalls(setup: ReturnType<typeof newDeploymentProject>) {
  return readFileSync(setup.calls, 'utf8').trim().split('\n').map((call: string) =>
    call.replace(/--env-file \/tmp\/[^ ]+\/edge\.env/, '--env-file <rotation>/edge.env')
  );
}

const expectedDeploymentCalls = [
  'exec -- supabase db push --remote=hjtdappsrhbxgjzeexdd --include-all --yes',
  'exec -- supabase functions deploy --remote=hjtdappsrhbxgjzeexdd --use-api --yes inventory-command',
  'exec -- supabase secrets set --remote=hjtdappsrhbxgjzeexdd --env-file <rotation>/edge.env --yes',
  'curl https://hjtdappsrhbxgjzeexdd.supabase.co/functions/v1/sync-scheduler/ready',
  'curl https://hjtdappsrhbxgjzeexdd.supabase.co/functions/v1/sync-scheduler/install',
  'curl https://hjtdappsrhbxgjzeexdd.supabase.co/functions/v1/sync-scheduler/health',
  'curl https://hjtdappsrhbxgjzeexdd.supabase.co/functions/v1/sync-scheduler/finalize',
];

afterEach(() => {
  for (const project of temporaryProjects.splice(0)) {
    rmSync(project, { recursive: true, force: true });
  }
});

describe('backend deployment', () => {
  it('does not publish Windows installers for test-only changes and serializes releases', () => {
    expect(release).toContain("- '!src/**/*.test.ts'");
    expect(release).toContain('group: windows-release-${{ github.ref }}');
    expect(release).toContain('cancel-in-progress: false');
  });

  it('runs on every main push so GitHub cannot truncate backend path detection', () => {
    const pushTrigger = backend.match(/^  push:\n((?:^    .*\n)+)/m)?.[1] ?? '';
    expect(pushTrigger, 'missing backend push trigger').toMatch(/branches:\s*\[main\]/);
    expect(pushTrigger).not.toMatch(/paths(?:-ignore)?:/);
    expect(backend).toContain('fetch-depth: 0');
  });

  it('deploys a backend change after more than 300 other changed files', () => {
    const setup = newDeploymentProject();
    for (let index = 0; index < 305; index += 1) {
      const path = join(setup.project, 'bulk', `file-${String(index).padStart(3, '0')}.txt`);
      mkdirSync(join(setup.project, 'bulk'), { recursive: true });
      writeFileSync(path, `${index}\n`);
    }
    mkdirSync(join(setup.project, 'supabase', 'functions', 'inventory-command'), { recursive: true });
    writeFileSync(join(setup.project, 'supabase', 'functions', 'inventory-command', 'index.ts'), 'export {};\n');
    const sha = commit(setup.project, 'large backend change');

    const result = runDeployment(setup, setup.initial, sha);

    expect(result.status, result.stderr).toBe(0);
    expect(normalizedDeploymentCalls(setup)).toEqual(expectedDeploymentCalls);
  });

  it('deploys current backend after a stale backend push is superseded by a frontend-only push', () => {
    const setup = newDeploymentProject();
    mkdirSync(join(setup.project, 'supabase', 'functions', 'inventory-command'), { recursive: true });
    writeFileSync(join(setup.project, 'supabase', 'functions', 'inventory-command', 'index.ts'), 'export {};\n');
    const backendSha = commit(setup.project, 'backend change');
    writeFileSync(join(setup.project, 'frontend.ts'), 'export {};\n');
    const currentSha = commit(setup.project, 'frontend only');

    const staleResult = runDeployment(setup, setup.initial, backendSha);
    const currentResult = runDeployment(setup, backendSha, currentSha);

    expect(staleResult.status).toBe(1);
    expect(staleResult.stderr).toContain('execução de produção está desatualizada');
    expect(currentResult.status, currentResult.stderr).toBe(0);
    expect(normalizedDeploymentCalls(setup)).toEqual(expectedDeploymentCalls);
  });

  it('rejects a stale production run before any remote write', () => {
    const setup = newDeploymentProject();
    mkdirSync(join(setup.project, 'supabase', 'functions', 'inventory-command'), { recursive: true });
    writeFileSync(join(setup.project, 'supabase', 'functions', 'inventory-command', 'index.ts'), 'export {};\n');
    const staleSha = commit(setup.project, 'backend change');
    writeFileSync(join(setup.project, 'newer.ts'), 'export {};\n');
    commit(setup.project, 'newer main');
    command('git', ['checkout', '--detach', staleSha], setup.project);

    const result = runDeployment(setup, setup.initial, staleSha);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('execução de produção está desatualizada');
    expect(readFileSync(setup.calls, 'utf8')).toBe('');
  });

  it('deploys every verified function after applying migrations to the same project', () => {
    const inventory = deployScript.match(/^functions=\$\(node scripts\/verify-edge-functions\.mjs --list\)/m);
    const migrations = deployScript.match(/^npm exec -- supabase db push --remote="\$project_ref" .*--yes/m);
    const deploy = deployScript.match(/^bash scripts\/rotate-sync-scheduler\.sh "\$project_ref" "\$\{function_names\[@\]\}"/m);
    expect(inventory, 'deployment must consume the verified inventory').not.toBeNull();
    expect(deployScript).toContain('mapfile -t function_names <<< "$functions"');
    expect(migrations, 'hosted migrations must run with explicit confirmation').not.toBeNull();
    expect(deploy, 'deployment must pass all verified names to failure-safe rotation').not.toBeNull();
    expect(inventory!.index!).toBeLessThan(migrations!.index!);
    expect(migrations!.index!).toBeLessThan(deploy!.index!);
    expect(backend).toContain('bash scripts/deploy-backend.sh');
    expect(backend).toContain('/functions/v1/release-broker/health');
    expect(backend).toContain('[[ -n "$SUPABASE_ACCESS_TOKEN" && -n "$SUPABASE_DB_PASSWORD" ]]');
  });

  it('gates Windows promotion on an OIDC-authenticated production readiness check', () => {
    const backendJob = release.match(/^  backend:\n((?:^    .*\n)+)/m)?.[1] ?? '';
    const releaseJob = release.match(/^  release:\n(.*)/ms)?.[1] ?? '';
    expect(backendJob).toMatch(/^    runs-on: ubuntu-24\.04$/m);
    expect(backendJob).toMatch(/^    environment: production$/m);
    expect(backendJob).toMatch(/^      id-token: write$/m);
    expect(backendJob).toContain('audience=aldodsack-release');
    expect(backendJob).toContain('/functions/v1/release-broker/secrets');
    expect(releaseJob).toMatch(/^    needs: backend$/m);
    expect(releaseJob).toMatch(/^    environment: production$/m);
    expect(releaseJob).toMatch(/^      id-token: write$/m);
    expect(releaseJob).toContain('/release-broker/promote');
    expect(releaseJob.indexOf('/realtime/v1/api/broadcast')).toBeGreaterThan(releaseJob.indexOf('/release-broker/promote'));
    expect(releaseJob).toContain('topic = "desktop-updates-$channel"');
    expect(releaseJob).toContain("event = 'published'; payload = @{}");
    expect(releaseJob).not.toMatch(/\balways\(\)|\bcontinue-on-error:/);
  });

  it('retrieves release credentials with GitHub OIDC instead of repository secrets', () => {
    expect(release).toContain('audience=aldodsack-release');
    expect(release).toContain('/functions/v1/release-broker/secrets');
    expect(release).toContain('::add-mask::');
    expect(release).toContain('TAURI_SIGNING_PRIVATE_KEY');
    expect(release).toContain('SUPABASE_SERVICE_ROLE_KEY');
    expect(release).toContain('VITE_SUPABASE_PUBLISHABLE_KEY=$($broker.publishable_key)');
    expect(release).not.toContain('secrets.TAURI_SIGNING_PRIVATE_KEY');
    expect(release).not.toContain('secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD');
    expect(release).not.toContain('secrets.SUPABASE_SERVICE_ROLE_KEY');
    expect(release).not.toContain('secrets.VITE_SUPABASE_PUBLISHABLE_KEY');
    expect(release).not.toMatch(/sb_publishable_[A-Za-z0-9_-]{10,}/);
    expect(release).not.toContain('REPLACE_WITH_TAURI_UPDATER_PUBLIC_KEY');
  });

  it('keeps manual Windows releases off non-production branches', () => {
    const backendJob = release.match(/^  backend:\n((?:^    .*\n)+)/m)?.[1] ?? '';
    expect(backendJob).toMatch(/^    if: \$\{\{ github\.ref == 'refs\/heads\/main' \}\}$/m);
  });

  it('publishes validated stable or beta policy without changing the signed artifact', () => {
    expect(release).toMatch(/channel:[\s\S]*?type: choice[\s\S]*?stable[\s\S]*?beta/);
    expect(release).toMatch(/minimum_version:[\s\S]*?type: string/);
    expect(release).toMatch(/mandatory:[\s\S]*?type: boolean/);
    expect(release).toContain("$artifactPath = \"$channel/$version/$($artifact.Name)\"");
    expect(release).toContain("p_channel=$channel");
    expect(release).toContain("p_minimum_version=$minimumVersion");
    expect(release).toContain("p_mandatory=$mandatory");
    expect(release).toContain('ACTIONS_ID_TOKEN_REQUEST_URL&audience=aldodsack-release');
    expect(release).toContain("[version]$minimumVersion -gt [version]$version");
    expect(release).toContain("Get-Content ($artifact.FullName + '.sig')");
    expect(release).toContain('$artifact = $installer');
    expect(release).not.toContain("Get-ChildItem 'src-tauri/target/release/bundle/nsis/*.nsis.zip'");
    expect(release).not.toContain('Compress-Archive -LiteralPath $installer.FullName');
    expect(release).not.toContain('tauri signer sign --app-version $version $artifact.FullName');
    expect(release).toContain('/storage/v1/object/desktop-installers/$installerPath');
    expect(release).toContain('/storage/v1/object/desktop-installers/$channel/latest.exe');
    expect(release).toContain('/storage/v1/object/public/desktop-installers/stable/latest.exe');
    expect(release).toContain('Invoke-WebRequest -UseBasicParsing -SkipHttpErrorCheck');
    expect(release).toContain('$previousBytes[0] -ne 0x4D');
    expect(release).toContain("$responseBody -notmatch 'NoSuchKey|Object not found'");
    expect(release).toContain("Start-Process -FilePath $previousInstaller -ArgumentList '/S' -Wait");
    expect(release).toContain("Start-Process -FilePath $currentInstaller.FullName -ArgumentList '/S' -Wait");
    expect(release).toContain("$installed.DisplayVersion -ne $version");
    expect(release).toContain("- '.github/workflows/release-windows.yml'");
    expect(release).toContain("'User-Agent' = 'aldodsack-release-bot/1.0'");
    expect(release.match(/'x-upsert' = 'true'/g)?.length).toBeGreaterThanOrEqual(3);
    expect(release).not.toContain('tagName:');
    expect(release).not.toContain('releaseName:');

    expect(releasePolicyMigration).toMatch(/p_channel text/);
    expect(releasePolicyMigration).toMatch(/p_minimum_version text/);
    expect(releasePolicyMigration).toMatch(/p_mandatory boolean/);
    expect(releasePolicyMigration).toMatch(/p_channel not in \('stable', 'beta'\)/);
    expect(releasePolicyMigration).toMatch(/p_minimum_version !~ '\^\[0-9\]/);
    expect(releasePolicyMigration).toMatch(/insert into public\.desktop_releases[\s\S]*?minimum_version[\s\S]*?mandatory/);
  });

  it('runs lint, function inventory, dependency and secret checks in CI', () => {
    for (const command of ['npm run lint', 'npm run verify:functions', 'npm run test:security']) {
      expect(checks).toContain(`run: ${command}`);
    }
    expect(checks).toMatch(/\bgitleaks\b[\s\S]*?--redact=100\b/);
  });
});

describe('Edge Function inventory', () => {
  it('reports all current deployable function directories', () => {
    const directories: { name: string; isDirectory(): boolean }[] =
      readdirSync(join(repository, 'supabase/functions'), { withFileTypes: true });
    const expected = directories
      .filter(entry => entry.isDirectory() && !/^[_.]/.test(entry.name))
      .map(entry => entry.name)
      .sort();
    const result = runInventory(repository);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/)).toEqual(expected);
  });

  it('discovers a new function and honors a custom entrypoint from JSONC', () => {
    const project = newProject();
    addFunction(project, '_shared');
    addFunction(project, 'windows-updates', 'index.ts');
    addFunction(project, 'future-function', 'handler.js');
    writeFileSync(join(project, 'supabase', 'config.jsonc'), `{
      // A supported custom entrypoint.
      "functions": {
        "future-function": { "entrypoint": "./functions/future-function/handler.js" },
      },
    }\n`);
    const result = runInventory(project);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout.trim().split(/\r?\n/)).toEqual(['future-function', 'windows-updates']);
  });

  it('fails before returning a partial inventory when an entrypoint is missing', () => {
    const project = newProject();
    addFunction(project, 'inventory-command', 'index.ts');
    addFunction(project, 'incomplete-function');
    const result = runInventory(project);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
    expect(result.stderr).toContain('incomplete-function');
    expect(result.stderr).toContain('index.ts');
  });
});
