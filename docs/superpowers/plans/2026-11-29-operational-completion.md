# Operational Completion Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Complete the daily operational product with dashboard, alerts, listing/price operations, richer orders, CSV exchange and first-organization onboarding.

**Architecture:** PostgreSQL exposes tenant-scoped views and narrowly authorized RPCs. React screens consume those contracts through the authenticated Supabase client. Marketplace mutations become auditable queued commands; providers remain capability-gated.

**Tech Stack:** Tauri 2, React 19, TypeScript, Supabase PostgreSQL/RLS/Edge Functions, Vitest, pgTAP.

**Spec:** `docs/superpowers/specs/2026-11-29-operational-completion-design.md`

## Global Constraints

- Brazilian Portuguese UI.
- Only GitHub `algodsack-crypto/aldodsack` and Supabase `hjtdappsrhbxgjzeexdd`; never Sorax.
- Central inventory is authoritative; marketplace secrets remain server-side.
- CSV limit is 5,000 rows and marketplace writes stay capability-gated.
- Every organization-owned query and command is tenant scoped.

## Review Focus

- A user switching organizations never retains dashboard, order or listing data from the previous organization.
- A malformed or oversized CSV reports errors without silently dropping rows.
- Repeated price commands do not create duplicate provider writes.
- A disconnected/disabled marketplace account can record a draft but cannot execute an external mutation.
- Zero-stock and unmapped-listing alerts converge after inventory or mapping changes.

---

### Task 1: Operational read model, alerts and dashboard

**Files:**
- Create: `supabase/migrations/20261129006000_operational_dashboard.sql`
- Create: `src/features/dashboard/DashboardPage.tsx`
- Test: `supabase/tests/operational_dashboard.sql`, `src/features/dashboard/DashboardPage.test.tsx`
- Modify: `src/App.tsx`, `src/styles.css`

**Interfaces:**
- Produces `operational_dashboard` and `replenishment_alerts` security-invoker views scoped by `organization_id`.
- Produces dashboard cards and alert tables with loading, empty and error states.

- [ ] Write SQL/UI tests for counts, tenant isolation, zero stock, unmapped listings and organization switching.
- [ ] Run focused tests and verify RED.
- [ ] Implement views, grants, dashboard screen and navigation.
- [ ] Run focused tests and verify GREEN.
- [ ] Commit.

### Task 2: Audited listing and price operations

**Files:**
- Create: `supabase/migrations/20261129007000_listing_commands.sql`
- Create: `src/features/listings/ListingsPage.tsx`
- Test: `supabase/tests/listing_commands.sql`, `src/features/listings/ListingsPage.test.tsx`
- Modify: `supabase/functions/marketplace-worker/runtime.ts`, `src/App.tsx`

**Interfaces:**
- Produces `listing_commands`, `request_listing_command(org, channel, account, listing, variation, kind, payload, idempotency_key)` and tenant policies.
- Consumes provider capabilities; commands remain queued when writes are disabled and never mutate the confirmed listing price prematurely.

- [ ] Write failing tests for invalid prices, duplicate idempotency, cross-tenant denial, disabled writes and confirmed updates.
- [ ] Verify RED.
- [ ] Implement database command queue, UI filters/editor and worker dispatch boundary.
- [ ] Verify SQL, Node and UI suites GREEN.
- [ ] Commit.

### Task 3: Rich order operations and CSV exports

**Files:**
- Create: `src/features/orders/OrderDetails.tsx`, `src/lib/csv.ts`
- Modify: `src/features/orders/OrdersPage.tsx`
- Test: `src/features/orders/OrdersPage.test.tsx`, `src/lib/csv.test.ts`

**Interfaces:**
- Produces `toCsv(headers, rows): string` with formula-injection protection and UTF-8 BOM download data.
- Orders support organization, channel, status and text filters, item detail and current-result export.

- [ ] Write failing tests for filters, details, escaped CSV and spreadsheet formulas.
- [ ] Verify RED.
- [ ] Implement order detail/filter/export behavior without privileged client access.
- [ ] Verify UI/typecheck/build GREEN.
- [ ] Commit.

### Task 4: CSV product import and first-organization onboarding

**Files:**
- Create: `supabase/migrations/20261129008000_onboarding_import.sql`
- Create: `src/features/import/ImportPage.tsx`, `src/features/onboarding/OnboardingPage.tsx`
- Test: `supabase/tests/onboarding_import.sql`, adjacent UI tests.
- Modify: `src/App.tsx`

**Interfaces:**
- Produces `bootstrap_organization(name)` once per unscoped authenticated user.
- Produces `import_catalog_rows(org, rows jsonb)` limited to 5,000 rows with per-row result objects and upsert by organization/SKU.

- [ ] Write failing tests for one-time bootstrap, cross-user denial, malformed/duplicate/oversized imports and row reports.
- [ ] Verify RED.
- [ ] Implement RPCs, onboarding and CSV import UI.
- [ ] Verify SQL/UI suites GREEN.
- [ ] Commit.

### Task 5: Integrated completion and deployment

**Files:**
- Modify: `README.md`, `docs/integrations/ENTREGA-MVP.md`, `.github/workflows/check.yml`
- Test: full existing suites plus new operational scenarios.

**Interfaces:** CI and docs state exactly which features are complete and which external credentials gate live marketplace execution and signed releases.

- [ ] Add integrated scenario covering onboarding, import, alert, price command and order export.
- [ ] Run Node, Vitest, PostgreSQL, typecheck, web build and Windows checks.
- [ ] Apply new migrations to Supabase E-commerce and publish functions if changed.
- [ ] Publish branch, review, merge only on green CI and update documentation.
- [ ] Commit.

