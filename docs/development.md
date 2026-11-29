# Development and environment setup

## Environment separation

| Environment | Data | Provider applications | Deployment |
| --- | --- | --- | --- |
| Development | Local Supabase/Postgres and fictional seed | Mocks only | Developer machine |
| Staging | Separate Supabase project | Dedicated test/sandbox apps | Protected `staging` GitHub environment |
| Production | Dedicated E-commerce project | Approved production apps | Protected `production` environment from current `main` only |

Never point development or staging at production, never share OAuth applications or keys, and never use any Sorax resource. `scripts/deploy-backend.sh` rejects a staging reference equal to the production reference.

## Toolchain

- Node.js 24 and npm 11 (`package-lock.json` is authoritative).
- Rust stable, at least 1.92, with `rustfmt` and `clippy`.
- Supabase CLI 3.4.0. CLI v3 defaults to local operations; hosted mutations in CI use an explicit remote project reference.
- PostgreSQL 17, pgTAP and Perl `prove` for database verification.
- Windows: Visual Studio C++ Build Tools, Windows SDK and WebView2.

## Local setup

```bash
git clone https://github.com/algodsack-crypto/aldodsack.git
cd aldodsack
npm ci
cp .env.example .env
npx supabase --help
npx supabase start
npm run tauri -- dev
```

`supabase/config.jsonc` registers `supabase/seed.sql` but intentionally leaves automatic seeding disabled. Reset migrations first, then opt in from a disposable database session whose connection URL is supplied through the local secret store:

```bash
npx supabase db reset --no-seed
PGOPTIONS='-c aldodsack.demo_seed=enabled' \
  psql "$LOCAL_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/seed.sql
```

Do not print `LOCAL_DATABASE_URL` or save it in shell history. The seed checks the session marker before any insert, records a signed-internal demo marker, verifies fixed organization/user/profile/role metadata on rerun and rolls back on a collision. It contains no credentials or real personal data and is for disposable development/staging databases only.

## Configuration

Desktop `.env` may contain only:

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_replace_me
```

Provider secrets belong in the target Supabase project's Edge Function secrets. Deployment credentials and signing keys belong in protected GitHub environment secrets. Exact provider names and callback setup are in [marketplace integrations](integrations/marketplaces.md); release secrets are in [release/update](release-and-update.md).

## Safe secret setup order

1. Create distinct development/staging/production Supabase projects and provider applications; verify project references and callback URLs before storing anything.
2. Configure the protected GitHub environment variables/secrets needed to deploy: `SUPABASE_PROJECT_REF` for staging, then `SUPABASE_ACCESS_TOKEN` and `SUPABASE_DB_PASSWORD`. Production uses the repository-pinned E-commerce reference.
3. Configure required project-wide Edge Function secrets from a permission-restricted temporary env file: `SUPABASE_DB_URL`, the Mercado Livre/Marketplace worker set, and the Mercado Pago set listed in [security](security.md#complete-secret-inventory). Never print values or pass values as command-line arguments. Delete the temporary file after `supabase secrets set --env-file` succeeds.
4. Set one random `ML_WORKER_KEY` project secret. The scheduler and `marketplace-worker` must receive the same `ML_WORKER_KEY`; it is distinct from `SYNC_SCHEDULER_KEY`.
5. Run the backend workflow. It applies migrations, deploys every verified function, automatically rotates `SYNC_SCHEDULER_KEY`, updates Vault/cron, checks readiness/health and finalizes or rolls back.
6. Verify secret **names only**, function deployment, `sync_scheduler_status()` and a staging scheduler/worker run. Never print, download or compare secret values in logs.
7. Complete controlled provider OAuth/webhook/read-write acceptance. These credentials, approvals and live checks are an external gate; the deploy script cannot create or approve provider applications.
8. Configure updater/signing secrets only in the protected GitHub release environment, then perform the signed Windows upgrade acceptance in [release/update](release-and-update.md).

## Verification commands

```bash
npm ci
npm run test:security
npm run typecheck
npm run lint
npm run verify:functions
npm test
bash tests/foundation/discovery.sh
npm run build
npm run test:db
bash tests/foundation/tap-regression.sh
bash tests/foundation/task11-handoff.sh
```

Native checks:

```bash
cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
npm run tauri -- build --no-bundle -- --locked
```

The Linux host needs GTK/WebKit development packages for Rust linking. The Windows CI job is the authoritative platform build. Do not call a release installable until the signed NSIS artifact and update manifest have been produced with real secrets.

## Database changes

1. Read the current Supabase changelog and relevant official documentation.
2. Discover CLI syntax with `npx supabase <group> --help`.
3. Create a migration with `npx supabase migration new descriptive_name`; do not invent timestamps.
4. Write pgTAP/RLS/concurrency coverage first, observe the expected failure, then implement.
5. Run `npm run test:db`, including the legacy upgrade fixture.
6. Use expand/migrate/contract. Destructive contraction waits until the minimum supported desktop version has advanced.

## Deployment

Pull requests run `.github/workflows/check.yml`. A staging dispatch uses a distinct `SUPABASE_PROJECT_REF`. Production backend deployment is accepted only for the current `main` SHA. The workflow runs migrations, deploys every discovered Edge Function and rotates the scheduler key without downtime. See [architecture](architecture.md) and [security](security.md).
