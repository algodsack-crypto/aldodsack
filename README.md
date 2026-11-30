# Gerenciador E-commerce

Windows desktop ERP for centralized catalog, inventory, orders, pricing, listings, reports and marketplace operations. The desktop is Tauri 2 + React/TypeScript; Supabase Postgres is the transactional source of truth. The interface and [complete operator manual](docs/usuario/manual-completo.md) are in Brazilian Portuguese.

## Honest delivery status

The repository contains the complete inventory, order, financial, mapping, pricing, reporting, synchronization, Mercado Livre, Mercado Pago, Shopee v2 adapter and signed-updater code with automated coverage. The Supabase backend and signed Windows updater are production-activated through version **0.1.6**, including an automated previous-to-current installation test. Marketplace providers still require owner-provisioned applications, credentials entered securely inside the app and controlled acceptance; Shopee writes remain fail-closed until official Open Platform partner approval and account capabilities are present.

See the [completion matrix](docs/completion-matrix.md) for requirement-by-requirement evidence and external gates. No Sorax repository, database or account belongs to this project.

## Quick start

Requirements: Node.js 24, npm 11, Rust stable (minimum 1.92), Supabase CLI 3.4, PostgreSQL 17 + pgTAP + `prove`, and the Windows C++ build tools/WebView2 for native bundles.

```bash
npm ci
cp .env.example .env
npm run typecheck
npm test
npm run build
npm run test:db
npm run tauri -- dev
```

Set only the public values in `.env`:

| Variable | Purpose |
| --- | --- |
| `VITE_SUPABASE_URL` | HTTPS URL of the dedicated E-commerce Supabase project |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Public `sb_publishable_...` key for that same project |

Never put provider client secrets, refresh tokens, service-role keys or signing private keys in `.env`, the desktop bundle, chat, issues or source control.

## Documentation

- [Architecture](docs/architecture.md)
- [Development and environments](docs/development.md)
- [Database and RLS](docs/database-and-rls.md)
- [Security](docs/security.md)
- [Marketplace integrations](docs/integrations/marketplaces.md)
- [Release and automatic update](docs/release-and-update.md)
- [Backup and recovery](docs/backup-recovery.md)
- [Troubleshooting](docs/troubleshooting.md)
- [Manual completo do usuário](docs/usuario/manual-completo.md)

## Verification

```bash
npm ci
npm run typecheck
npm run lint
npm run verify:functions
npm test
npm run build
npm run test:security
npm run test:db
bash tests/foundation/task11-handoff.sh

cargo fmt --manifest-path src-tauri/Cargo.toml -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --locked -- -D warnings
cargo test --manifest-path src-tauri/Cargo.toml --locked
```

The Windows job in [`.github/workflows/check.yml`](.github/workflows/check.yml) is authoritative for native Tauri compilation. Local Linux Rust verification can require GTK/WebKit system libraries that are not part of a Windows bundle.

## Deploy and release

Backend deployment is environment-gated by [`.github/workflows/deploy-backend.yml`](.github/workflows/deploy-backend.yml). Windows releases are built, signed and promoted by [`.github/workflows/release-windows.yml`](.github/workflows/release-windows.yml). Follow the [release runbook](docs/release-and-update.md); never run production deployment with staging references or reuse secrets across environments.
