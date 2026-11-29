# Backup and recovery runbook

## Scope and objectives

Back up the Supabase Postgres database, Storage release objects, GitHub release metadata and environment configuration inventory. Provider credentials must be recreated/rotated from their authoritative dashboards; do not export plaintext secrets into backup files.

Define production RPO/RTO with the owner before launch. Supabase managed backup/PITR availability depends on the selected plan and must be verified in the dashboard. Retention tables are operational history, not backups.

## Backup procedure

1. Confirm the project reference and environment; stop if it is Sorax or an unknown project.
2. Record current app version, migration list, active release rows and provider connection health without exposing tokens.
3. Use the current official Supabase Dashboard backup/PITR controls or `pg_dump` over the approved database connection. Encrypt exported dumps at rest and restrict access.
4. Export the `desktop-releases` Storage inventory and preserve signed artifacts/signatures. Keep release records indefinitely.
5. Preserve protected GitHub releases and workflow logs according to organization policy.
6. Store checksums, creation time, PostgreSQL version and restoration instructions next to—not inside—the encrypted secret store.

Example logical backup after supplying an approved connection string through the shell secret store:

```bash
pg_dump --format=custom --no-owner --no-acl "$DATABASE_URL" > ecommerce-$(date +%F).dump
sha256sum ecommerce-*.dump
```

Never put `DATABASE_URL` in command history, documentation, source or CI logs.

## Restore rehearsal

At least quarterly and before a risky migration:

1. Create an isolated staging project/database with no production webhooks or provider credentials.
2. Restore the dump/PITR snapshot.
3. Apply only migrations newer than the snapshot using the pinned repository/CLI.
4. Run `npm run test:db` against a disposable cluster and the staging smoke checks.
5. Verify organization counts, representative balances versus movement history, order/payment totals, open sync conflicts and active release metadata.
6. Rotate all staging secrets and delete the rehearsal environment after evidence is retained.

## Production recovery

1. Declare the incident and pause provider consumers/releases if new writes would worsen it.
2. Choose PITR or logical restore based on the incident time and approved RPO.
3. Restore into a new isolated target first. Do not overwrite the only production database without an approved, tested cutover.
4. Validate migrations, RLS, ledger invariants and organization isolation.
5. Cut over project configuration/DNS only through the controlled deployment process.
6. Rotate Supabase/provider/scheduler secrets, re-register callbacks when the project URL changed and reconcile every connected marketplace.
7. Resume workers gradually; review dead letters and conflicts rather than discarding them.

## Retention and deletion

Ordinary jobs/payload references are eligible after 90 days. Dead-letter/conflict/security audit evidence is retained 365 days. Releases are indefinite. Legal/incident holds override cleanup. Audit pruning is an operational action and must be reviewed, exported when required and executed in bounded batches; it is not currently automated by repository migration.

See [database/RLS](database-and-rls.md), [security](security.md) and [release/update](release-and-update.md).
