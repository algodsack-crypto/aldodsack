# Full E-commerce ERP Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete the original Windows inventory ERP scope with production-grade domain flows, autonomous synchronization, reports, marketplace capability gates and in-place updates.

**Architecture:** Extend the existing Supabase/Postgres modular monolith through additive organization-scoped migrations and transactional RPCs. Keep inventory authoritative, project external activity through an idempotent inbox/outbox worker, and expose each vertical flow in the Tauri/React client. External providers share a capability-aware adapter contract so code can be complete while unavailable credentials remain safely disabled.

**Tech Stack:** Tauri 2, React 19, TypeScript 5.9, Supabase/Postgres/Auth/RLS/Storage/Cron/Edge Functions, Vitest, Node test runner, pgTAP and GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-11-29-full-erp-completion-design.md`

## Global Constraints

- User-facing copy is Brazilian Portuguese; developer documentation and identifiers are English.
- Every business table is scoped by `organization_id`, has least-privilege RLS and is covered by cross-tenant tests.
- Inventory changes only through transactional commands; external synchronization starts from an outbox record committed with the stock change.
- Money uses integer minor units and ISO currency; timestamps use `timestamptz`; provider writes are idempotent and confirmed before becoming synchronized.
- Provider secrets never enter the frontend, repository, logs or chat; unavailable capabilities remain visibly disabled.
- Bulk/destructive actions require preview, affected counts and explicit confirmation.
- Existing inventory/order semantics remain backward compatible through additive migrations.
- No completion claim before automated verification and independent review; no live-activation claim before controlled external tests.

## Review Focus

- Duplicate/out-of-order provider events must not double-charge, double-reserve or restore stock twice; pinned in Tasks 4 and 8.
- Concurrent stock changes and retries must converge without negative stock or stale marketplace quantities; pinned in Tasks 3 and 8.
- Cross-organization identifiers and guessed UUIDs must return no data and perform no mutation; pinned in Tasks 2–10.
- Currency rounding, negative discounts/refunds and time-zone boundaries must produce stable report totals; pinned in Tasks 4, 6 and 7.
- Offline, unsigned, mandatory and incompatible updates must fail safely without making the installed app unusable; pinned in Task 10.

---

### Task 1: Complete backend deployment and quality gates

**Files:**
- Modify: `.github/workflows/check.yml`
- Modify: `.github/workflows/release-windows.yml`
- Create: `.github/workflows/deploy-backend.yml`
- Modify: `package.json`
- Create: `scripts/verify-edge-functions.mjs`
- Test: `src/release-workflows.test.ts`

**Interfaces:**
- Consumes: existing Supabase CLI configuration and GitHub environment secrets.
- Produces: backend deploy workflow covering every function; `npm run lint`, `npm run test:security`, `npm run verify:functions`.

- [ ] Write failing workflow contract tests that assert `supabase/**` triggers deployment, every function directory is deployed, and release cannot promote before backend deployment.
- [ ] Run `npm test -- src/release-workflows.test.ts` and verify the new assertions fail.
- [ ] Implement the backend workflow, function inventory verifier, dependency/secret checks and environment gates without embedding credentials.
- [ ] Run `npm run typecheck && npm test && npm run verify:functions` and verify success.
- [ ] Commit with `ci: deploy and verify complete backend`.

### Task 2: Identity, RBAC and organization administration

**Files:**
- Create: `supabase/migrations/20261129009000_identity_rbac.sql`
- Create: `supabase/tests/identity_rbac.sql`
- Create: `src/features/settings/SettingsPage.tsx`
- Create: `src/features/settings/SettingsPage.test.tsx`
- Create: `src/features/auth/PasswordRecovery.tsx`
- Modify: `src/features/auth/Login.tsx`
- Create: `src/lib/permissions.ts`

**Interfaces:**
- Consumes: `auth.users`, `profiles`, `organizations`, `organization_members`.
- Produces: roles `administrator | manager | operator | viewer`; `has_permission(module text, action text, organization uuid) -> boolean`; member invite/update/remove and audit RPCs.

- [ ] Write failing pgTAP and component tests for the four roles, module/action denial, cross-tenant access, password recovery and member lifecycle.
- [ ] Run focused database/component suites and verify failures.
- [ ] Add additive role migration, permission grants, immutable audit log and security-definer administration RPCs with explicit authorization.
- [ ] Implement profile, company, users, permissions and recovery UI with disabled/hidden actions derived from `has_permission`.
- [ ] Run focused suites plus `npm run typecheck`; verify all pass.
- [ ] Commit with `feat: add organization administration and rbac`.

### Task 3: Rich catalog, inventory locations and replenishment

**Files:**
- Create: `supabase/migrations/20261129010000_catalog_inventory_complete.sql`
- Create: `supabase/tests/catalog_inventory_complete.sql`
- Modify: `src/features/catalog/CatalogPage.tsx`
- Create: `src/features/catalog/ProductEditor.tsx`
- Modify: `src/features/inventory/InventoryPage.tsx`
- Create: `src/features/inventory/StockHistory.tsx`
- Create: `src/features/inventory/ReplenishmentPage.tsx`
- Create: `src/lib/spreadsheet.ts`
- Test: `src/features/catalog/ProductEditor.test.tsx`
- Test: `src/features/inventory/InventoryPage.test.tsx`

**Interfaces:**
- Consumes: existing products, variations, warehouses and stock command.
- Produces: categories, suppliers, product images, barcodes, attributes, warehouse bins, stock conditions, per-SKU levels, kits; `preview_catalog_import`, `apply_catalog_import`, `stock_transfer`, `stock_reclassify` RPCs.

- [ ] Write failing database tests for rich fields, unique barcode per organization, kit cycles, damaged/incoming balances, concurrent transfers and replenishment calculations.
- [ ] Write failing UI tests for product edit, barcode search, transfer, history, bulk preview and CSV/XLSX export.
- [ ] Run focused suites and verify failures.
- [ ] Implement additive schema/RLS/RPCs and same-transaction stock outbox creation.
- [ ] Implement catalog editor, location/condition stock UI, history, replenishment, bulk import/export and kit management.
- [ ] Run database concurrency tests, component tests and typecheck; verify success.
- [ ] Commit with `feat: complete catalog and inventory operations`.

### Task 4: Customer, order, payment, shipping and return lifecycle

**Files:**
- Create: `supabase/migrations/20261129011000_order_financials.sql`
- Create: `supabase/tests/order_financials.sql`
- Modify: `src/features/orders/OrdersPage.tsx`
- Modify: `src/features/orders/OrderDetails.tsx`
- Create: `src/features/orders/OrderTimeline.tsx`
- Create: `src/features/orders/ReturnsPanel.tsx`
- Test: `src/features/orders/OrderDetails.test.tsx`

**Interfaces:**
- Consumes: existing orders, order items/events and inventory reservation lifecycle.
- Produces: customers, addresses, payments, shipments, returns, refunds and notes; `ingest_order_snapshot(jsonb)`, `record_payment_event(jsonb)`, `record_return_event(jsonb)` idempotent RPCs.

- [ ] Write failing pgTAP tests for money checks, duplicate/out-of-order events, partial refund, return after shipment, cancellation and cross-tenant IDs.
- [ ] Write failing UI tests for customer/value/payment/shipment/refund timeline and filters by date/customer/SKU.
- [ ] Run focused suites and verify failures.
- [ ] Implement normalized financial/logistics entities, idempotent ingestion and invariant-preserving stock transitions.
- [ ] Implement unified order list/detail, notes, tracking, returns/refunds and locale-safe exports.
- [ ] Run database, replay, component and typecheck suites; verify success.
- [ ] Commit with `feat: complete unified order lifecycle`.

### Task 5: Mapping intelligence, pricing engine and safe listing commands

**Files:**
- Create: `supabase/migrations/20261129012000_mapping_pricing_listings.sql`
- Create: `supabase/tests/mapping_pricing_listings.sql`
- Modify: `src/features/mappings/MappingPage.tsx`
- Create: `src/features/pricing/PricingPage.tsx`
- Modify: `src/features/listings/ListingsPage.tsx`
- Create: `src/features/listings/ListingEditor.tsx`
- Test: `src/features/pricing/PricingPage.test.tsx`
- Test: `src/features/listings/ListingEditor.test.tsx`

**Interfaces:**
- Consumes: rich variations/costs and marketplace listings/accounts.
- Produces: mapping suggestions/history/conflicts, price rules/history/promotions; `suggest_listing_mappings`, `preview_price_change`, `apply_price_change`, `preview_listing_bulk_command` RPCs.

- [ ] Write failing database tests for SKU/barcode matching confidence, duplicate conflicts, minimum price, fee/freight/margin formulas, currency rounding and bulk authorization.
- [ ] Write failing UI tests for suggested/bulk mappings, comparison, price preview/confirmation and full listing draft fields.
- [ ] Run focused suites and verify failures.
- [ ] Implement schema, deterministic matching, formula engine, history and audited preview/apply commands.
- [ ] Implement mapping, pricing and listing editor flows with provider capability controls.
- [ ] Run focused suites and typecheck; verify success.
- [ ] Commit with `feat: add intelligent mappings pricing and listings`.

### Task 6: Dashboard, reports, notifications and exports

**Files:**
- Create: `supabase/migrations/20261129013000_reporting_notifications.sql`
- Create: `supabase/tests/reporting_notifications.sql`
- Modify: `src/features/dashboard/DashboardPage.tsx`
- Create: `src/features/reports/ReportsPage.tsx`
- Create: `src/features/notifications/NotificationCenter.tsx`
- Test: `src/features/reports/ReportsPage.test.tsx`
- Modify: `src/lib/spreadsheet.ts`

**Interfaces:**
- Consumes: inventory, order financials, payments, listings and integration jobs.
- Produces: `dashboard_kpis`, `report_sales`, `report_profitability`, `report_inventory`, `report_sync_health` RPCs and organization notifications.

- [ ] Write failing database tests for period/channel filters, time-zone boundaries, returned/refunded totals, valuation and organization isolation.
- [ ] Write failing UI tests for KPIs, report filters, pagination, notification read state and CSV/XLSX exports.
- [ ] Run focused suites and verify failures.
- [ ] Implement indexed report functions/materialized aggregates where justified and notification policies.
- [ ] Implement executive dashboard, report workspace and notification center.
- [ ] Run explain/performance checks, focused suites and typecheck; verify success.
- [ ] Commit with `feat: add executive reporting and notifications`.

### Task 7: Mercado Pago integration contract and implementation

**Files:**
- Create: `supabase/functions/mercado-pago-oauth/index.ts`
- Create: `supabase/functions/mercado-pago-webhook/index.ts`
- Create: `supabase/functions/marketplace-worker/providers/mercado-pago.ts`
- Create: `supabase/functions/mercado-pago-webhook/index.test.mjs`
- Create: `supabase/functions/marketplace-worker/providers/mercado-pago.test.mjs`
- Create: `supabase/migrations/20261129014000_mercado_pago.sql`
- Modify: `src/features/integrations/IntegrationsPage.tsx`

**Interfaces:**
- Consumes: encrypted connection store and Task 4 payment/refund RPCs.
- Produces: OAuth/connect/disconnect, signed webhook verification, payment/refund fetch and idempotent persistence with a `mercado_pago` capability state.

- [ ] Write failing tests with official-format fixtures for signature/timestamp validation, replay, duplicate payment, refund ordering, rounding and malformed payload limits.
- [ ] Run provider and database tests and verify failures.
- [ ] Implement token storage/refresh, webhook verification, normalized fetch and payment/refund ingestion without logging secrets.
- [ ] Add connect/disconnect/status UI and explicit disabled guidance when credentials are absent.
- [ ] Run provider/component/typecheck suites; verify success without requiring live secrets.
- [ ] Commit with `feat: add mercado pago payments integration`.

### Task 8: Autonomous synchronization, reconciliation and conflict operations

**Files:**
- Create: `supabase/migrations/20261129015000_sync_reconciliation.sql`
- Create: `supabase/tests/sync_reconciliation.sql`
- Modify: `supabase/functions/marketplace-worker/runtime.ts`
- Modify: `supabase/functions/marketplace-worker/persistence.ts`
- Create: `supabase/functions/sync-scheduler/index.ts`
- Create: `src/features/sync/SyncPage.tsx`
- Create: `src/features/sync/SyncPage.test.tsx`

**Interfaces:**
- Consumes: transactional stock outbox, provider adapters and listing mappings.
- Produces: fan-out jobs, scheduled polling/reconciliation, dead-letter queue, `retry_sync_job`, `resolve_sync_conflict`, connection health and audit log.

- [ ] Write failing tests for multi-listing fan-out, duplicate/out-of-order delivery, lease expiry, 429 backoff, partial provider failure, stale write protection and concurrent stock convergence.
- [ ] Run worker/database tests and verify failures.
- [ ] Implement atomic outbox claiming, provider-account fan-out, scheduled reconciliation, dead-letter classification and conflict records.
- [ ] Implement sync health/log/detail, retry and conflict-resolution UI with permission checks.
- [ ] Run worker, database concurrency, component and typecheck suites; verify success.
- [ ] Commit with `feat: automate marketplace reconciliation`.

### Task 9: Complete Mercado Livre and official Shopee adapter

**Files:**
- Modify: `supabase/functions/marketplace-worker/providers/mercado-livre.ts`
- Modify: `supabase/functions/marketplace-worker/providers/mercado-livre.test.mjs`
- Modify: `supabase/functions/marketplace-worker/providers/shopee.ts`
- Modify: `supabase/functions/marketplace-worker/providers/shopee.test.mjs`
- Modify: `supabase/functions/shopee-oauth/index.ts`
- Modify: `supabase/functions/shopee-push/index.ts`
- Create: `supabase/functions/_shared/integrations/provider-contract.ts`
- Modify: `src/features/integrations/IntegrationsPage.tsx`

**Interfaces:**
- Consumes: Tasks 3–5 domain commands and Task 8 scheduler.
- Produces: common capability contract and normalized catalog/order/stock/price/listing/shipping/return operations for ML and Shopee.

- [ ] Write failing contract tests for capability discovery, token refresh, disconnect, pagination, order/payment/shipment/return normalization, signatures, replay and unavailable credentials.
- [ ] Run provider suites and verify failures.
- [ ] Complete Mercado Livre shipment/return/refund ingestion and capability-safe listing operations.
- [ ] Implement the Shopee v2 signing/OAuth/client/normalizers behind the existing approval gate using official contract fixtures; do not enable writes without configured credentials and capability approval.
- [ ] Add integration diagnostics, scopes, last sync, reconnect and disconnect UI.
- [ ] Run all provider, component and typecheck suites; verify success without live credentials.
- [ ] Commit with `feat: complete marketplace adapter contracts`.

### Task 10: Professional desktop shell and safe updater

**Files:**
- Modify: `src/App.tsx`
- Modify: `src/styles.css`
- Create: `src/components/AppShell.tsx`
- Create: `src/components/Dialog.tsx`
- Create: `src/components/ToastProvider.tsx`
- Create: `src/components/DataTable.tsx`
- Modify: `src/features/update/UpdateBanner.tsx`
- Modify: `supabase/functions/windows-updates/index.ts`
- Modify: `src-tauri/tauri.conf.json`
- Test: `src/features/update/UpdateBanner.test.tsx`
- Test: `src/components/AppShell.test.tsx`

**Interfaces:**
- Consumes: all feature pages and signed release registry.
- Produces: accessible routed shell, theme preference, reusable data/dialog/toast primitives and updater states `idle | available | downloading | ready | mandatory | error`.

- [ ] Write failing accessibility/navigation tests and updater tests for optional deferral, mandatory minimum, progress, offline, bad signature and incompatible platform.
- [ ] Run focused suites and verify failures.
- [ ] Implement persistent sidebar, grouped routes, responsive layout, dark mode, focus management, dialogs, toasts and data-table controls.
- [ ] Apply `minimum_version`, channel and compatibility rules in the signed feed and implement safe progress/install/restart/recovery UX.
- [ ] Run component/typecheck/build plus Rust format/Clippy/tests; verify success.
- [ ] Commit with `feat: complete desktop experience and updater`.

### Task 11: Documentation, seeds, full verification and live-activation runbook

**Files:**
- Modify: `README.md`
- Modify: `docs/architecture.md`
- Create: `docs/database-and-rls.md`
- Create: `docs/development.md`
- Create: `docs/security.md`
- Create: `docs/release-and-update.md`
- Create: `docs/backup-recovery.md`
- Create: `docs/troubleshooting.md`
- Create: `docs/integrations/marketplaces.md`
- Create: `docs/usuario/manual-completo.md`
- Create: `supabase/seed.sql`
- Modify: `supabase/config.jsonc`
- Create: `docs/completion-matrix.md`

**Interfaces:**
- Consumes: final implemented behavior and verification commands.
- Produces: operator/developer documentation, safe demo seed and requirement-to-evidence completion matrix.

- [ ] Create a 20-section completion matrix mapping every original requirement to schema, UI, tests, documentation or an explicit external activation gate.
- [ ] Write English developer/runbook/security/database/release documentation and the complete Portuguese user manual.
- [ ] Add organization-safe demonstration seed data with no credentials or real personal data.
- [ ] Run `npm ci && npm run typecheck && npm test && npm run build && npm run test:db`, then `cargo fmt --check && cargo clippy -- -D warnings && cargo test` in `src-tauri`; record exact results in the matrix.
- [ ] Build the Windows Tauri bundle in CI and verify artifact/update-manifest structure; perform an in-place upgrade test when signing secrets are available.
- [ ] Request independent whole-branch product, database/security and release reviews; fix every Critical/Important finding and rerun affected suites.
- [ ] Commit with `docs: complete product and operations handoff`.
