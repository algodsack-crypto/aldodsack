# Completion matrix

**Assessment basis:** production branch `main`, source request sections 1–20, integrated CI and the production deployments completed on 29 November 2026. “Implemented” means repository and CI evidence exists; “External activation” means credentials or approval controlled by the marketplace owner are still required.

Production validation is current through desktop version **0.1.6**: the migrations and 11 Edge Functions are active, the signed Windows installer was promoted, and CI validated installation over the previous version. Mercado Livre, Mercado Pago and Shopee remain intentionally disconnected until their credentials (and Shopee approval) are entered by the owner in the application.

| # | Original requirement | Status | Schema / backend evidence | UI / test / documentation evidence | External gate or gap |
| ---: | --- | --- | --- | --- | --- |
| 1 | Authentication and user management | Implemented and activated | `20261129230932_identity_rbac.sql`: four roles, permission matrix, invitations/audit; RLS membership policies | `Login`, `PasswordRecovery`, `SettingsPage`, organization/route tests; [database/RLS](database-and-rls.md) | The production owner and E-commerce organization are configured; additional users remain owner-managed |
| 2 | Central inventory management | Implemented | catalog/inventory migrations; `apply_inventory_command`, receipts, transfers, bins, kits, outbox; negative-stock/idempotency guards | Catalog/Inventory/Replenishment/History pages; catalog, inventory and race pgTAP; [manual §§6–8](usuario/manual-completo.md) | Scanner hardware acceptance remains device-specific; UI uses barcode search/input |
| 3 | Central product mapping | Implemented | listings/mappings/suggestions/conflicts/history, exact EAN/SKU matching and guarded resolution | `MappingPage`, mapping/listing tests; [manual §9](usuario/manual-completo.md) | Live import quality requires controlled provider catalog data |
| 4 | Mercado Livre integration | Implemented, not activated | ML private token/account/location tables; OAuth/webhook functions; provider catalog/order/stock/price/edit; sync/reconciliation jobs | provider/OAuth/webhook/worker tests; Integrations/Sync UI; [ML runbook](integrations/marketplaces.md#mercado-livre) | External activation: owner application, client credentials, registered callback/webhook and controlled seller tests |
| 5 | Mercado Pago integration | Implemented, not activated | MP private OAuth/PKCE, signed webhook, payment/refund normalization, explicit account/order links and review records | Mercado Pago provider/runtime/UI tests; [MP runbook](integrations/marketplaces.md#mercado-pago) | External activation: owner app/secrets and controlled payment/refund webhook test |
| 6 | Shopee integration | Implemented, not activated | Shopee v2 signed OAuth/refresh/disconnect, verified Push, cursor ingestion, catalog/order/payment/shipping/return normalization and capability-gated stock/price/listing operations | Provider/OAuth/Push/worker/pgTAP tests; diagnostics UI; [Shopee gate](integrations/marketplaces.md#shopee-v2-adapter-and-external-gate) | External activation requires partner approval, credentials, granted scopes and controlled shop tests; writes remain fail-closed until then |
| 7 | Unified orders | Implemented | customers/orders/items/payments/shipments/returns/refunds/events; immutable snapshots and stock invariants | Orders/details/timeline/returns UI tests; order/payment/return pgTAP; [manual §12](usuario/manual-completo.md) | Controlled provider order lifecycle tests remain external |
| 8 | Prices and commercial rules | Implemented | price settings/history, formulas, previews and capability revalidation | `PricingPage` tests; mapping/pricing pgTAP; [manual §10](usuario/manual-completo.md) | Provider publication depends on each approved capability |
| 9 | Listings and advertisements | Implemented for supported capabilities | listing command preview/history/queue; ML edit/status/price and exactly-once Shopee creation contracts | Listings/editor tests and worker/provider tests; [manual §11](usuario/manual-completo.md) | Live operations remain limited to capabilities granted by each provider account |
| 10 | Synchronization engine | Implemented | transactional outbox, leases, generation checks, retry/backoff/429, compensation, conflicts, scheduler/Vault rotation and pruning | Sync UI; worker/scheduler/concurrency/rotation tests; [architecture](architecture.md#integration-data-flow) | Hosted Cron/Vault/`pg_net` and real provider convergence must pass staging/production health checks |
| 11 | Dashboard | Implemented | currency/time-zone aware KPI RPCs and notifications | `DashboardPage`/notification UI tests; [manual §15](usuario/manual-completo.md) | Live accuracy depends on activated provider ingestion |
| 12 | Reports | Implemented core | sales/profitability/inventory/sync reporting with captured/refund/return periods and indexes | Reports CSV/XLSX tests, pgTAP/EXPLAIN; [manual §15](usuario/manual-completo.md) | Saved filter presets/advanced chart polish not implemented; exports/core reports are present |
| 13 | Automatic application updates | Implemented and activated | desktop release registry, mandatory/minimum/channel policy and public installer alias | `UpdateBanner`, feed/policy tests and successful signed 0.1.6 release workflow; [release runbook](release-and-update.md) | Future releases are built, signed, promoted and offered in-place by the same workflow |
| 14 | Supabase database | Implemented | normalized migrations, FKs/indexes/checks, RLS/private schemas, seed, RPCs and Edge Functions | pgTAP/RLS/race/upgrade suites; [database/RLS](database-and-rls.md) | Hosted backup/PITR and environment configuration require owner plan/account |
| 15 | Security | Implemented controls | least-privilege grants/RLS, private tokens, state/PKCE/signature/replay/idempotency/size guards, sanitized logs | security/provider/RLS tests, npm audit/Gitleaks CI; [security guide](security.md) | Production secret rotation and provider security reviews are operational gates |
| 16 | User interface | Implemented core in pt-BR | Route permission contract and organization scope | Sidebar/routes, theme, focus, dialogs/toasts/tables/forms/status/error states and accessibility tests; [manual](usuario/manual-completo.md) | Additional visual polish and bundle splitting are non-blocking; no claim of full hardware matrix |
| 17 | GitHub Actions and deployment | Implemented and active | production backend deploy applies migrations, publishes functions and rotates scheduler configuration; release workflow promotes installers | `check.yml`, `deploy-backend.yml`, `release-windows.yml`; successful production runs; [development](development.md#deployment) | Marketplace consoles remain controlled by the owner |
| 18 | Testing | Implemented repository suites | pgTAP, RLS, concurrency, upgrade, provider/webhook/idempotency and release contracts | Node/Vitest, full database suite, Rust/Clippy and Windows Tauri CI pass; signed previous→current upgrade passed | Live ML/MP/Shopee acceptance requires the owner's provider credentials and approved accounts |
| 19 | Documentation | Implemented in Task 11 | This matrix, architecture, database/RLS, development, security, release, backup, troubleshooting and integration runbooks | Complete Brazilian Portuguese [user manual](usuario/manual-completo.md); link/contract test | Provider console screenshots/tenant-specific values intentionally excluded |
| 20 | Implementation behavior / official contracts | Compliant with explicit gate | No guessed Shopee endpoint/signature; secrets remain server-side; provider capabilities fail closed | [Marketplace runbook](integrations/marketplaces.md), completion status and external checklist | Official provider terms can change; re-review current docs before activation |

## Code-complete and external activation gates

The code-complete and Windows-release gates are closed: all implementable sections have repository evidence, production deployment evidence and the integrated verification results below. The marketplace activation gate remains open only until controlled Mercado Livre, Mercado Pago and approved Shopee tests pass with owner-provided accounts.

No one should describe this project as “100% live” while either gate is open.

## Task 11 verification evidence

| Check | Task 11 result | Evidence/limitation |
| --- | --- | --- |
| Clean dependency install (`npm ci`) | PASS | 184 locked packages installed; npm reported one install script awaiting local `allowScripts` review, no install failure |
| TypeScript/lint/Edge Function discovery | PASS | Typecheck and lint exit 0; 10 Edge Functions discovered |
| Full Node/component/provider suite | PASS | 82 Node + 108 UI tests passed; 1 environment-dependent UI test intentionally skipped |
| Production frontend build | PASS | Vite build completed; non-blocking 530.14 kB chunk warning |
| PostgreSQL/pgTAP/RLS/concurrency/upgrade | PASS | Full disposable PostgreSQL runner passed all SQL/pgTAP, RLS, scenario, concurrency, kit and upgrade checks after final integration |
| Idempotent demonstration seed | PASS | Full migration stack + `seed.sql` applied twice on packaged PostgreSQL; roles/catalog/kit/mappings/order/payment/sync assertions passed and no credentials existed |
| Task 11 docs/links/config contract | PASS | `tests/foundation/task11-handoff.sh` verified files, 20 rows, local links, config and seed markers |
| Rust format/Clippy/tests | Partial | `cargo fmt --check` passed; Clippy and tests were blocked by missing Linux `glib-2.0` development metadata |
| Windows Tauri compile/bundle | not executed in this Task | CI definition exists; signed bundle requires GitHub Windows runner and real signing secrets |
| Signed manifest and in-place upgrade | not executed | External-only: real signing/release secrets and prior signed installer absent |

## Retention evidence

`sync_jobs` defaults to 90 days. Dead-letter/conflict records extend to 365 days and bounded pruning is versioned. Security/organization audit retention is documented as 365-day operational policy but automatic audit pruning is not versioned. Desktop release records are indefinite.
