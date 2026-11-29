# E-commerce Foundation Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver a usable Brazilian Portuguese Windows desktop inventory foundation with transactional stock, product mapping, permissions, and a path to marketplace integration.

**Architecture:** Tauri 2 presents a React UI. Supabase Auth, PostgreSQL RLS and server-side inventory operations provide durable shared state across computers. Integrations and release automation follow as independent plans after the foundation is verified.

**Tech Stack:** Tauri 2, Rust, React, TypeScript, Vite, Supabase PostgreSQL/Auth/Edge Functions, GitHub Actions.

**Spec:** `docs/superpowers/specs/2026-11-28-ecommerce-design.md`

## Global Constraints

- User-facing language: Brazilian Portuguese.
- Only repository `algodsack-crypto/aldodsack` and Supabase project `hjtdappsrhbxgjzeexdd`.
- Never put privileged Supabase keys or OAuth secrets in the desktop build.
- SKU mapping is variation-level; one internal variation may link to many external variations.
- Return to sellable stock requires confirmed physical receipt and condition.
- Confirm official API and Tauri documentation before fixing package versions or endpoint details.

## Review Focus

- Two simultaneous sales of the final unit: exactly one succeeds; stock never becomes negative (Task 3).
- A repeated order event: only one reservation or deduction occurs (Task 4).
- A user from another organization: cannot read or mutate inventory (Task 2).
- Two channel listings linked to one SKU: each preserves its external ID while deriving one available balance (Task 5).
- A cancellation after shipment: does not automatically restore sellable stock (Task 4).

## File map

`src/` holds UI screens and typed API adapters; `src-tauri/` holds desktop configuration; `supabase/migrations/` holds schema and policies; `supabase/functions/inventory-command/` holds privileged stock commands; `tests/` holds user flow tests. Keep migration, function and UI responsibilities separate. Package versions and exact generated config filenames come from current CLI scaffolding at execution time.

### Task 1: Desktop shell and sign-in

**Files:** Create `package.json`, `src/main.tsx`, `src/App.tsx`, `src/lib/supabase.ts`, `src/features/auth/Login.tsx`, generated `src-tauri/` files, `src/features/auth/Login.test.tsx`, `.env.example`.

**Interfaces:** `useSession(): { userId: string | null; loading: boolean }`; UI receives only Supabase URL and publishable key.

- [ ] Write a login test asserting Brazilian Portuguese labels, error state and authenticated navigation.
- [ ] Run the test and verify expected failure.
- [ ] Scaffold pinned Tauri 2/React/TypeScript project and implement sign-in/session persistence.
- [ ] Run component test, typecheck and Tauri development build; confirm success.
- [ ] Commit desktop shell and login.

### Task 2: Tenant schema, membership and RLS

**Files:** Create migrations under `supabase/migrations/` for `organizations`, `profiles`, `organization_members`, roles, products, variations and warehouses; create `supabase/tests/tenant_rls.sql`.

**Interfaces:** Every organization-owned row has `organization_id uuid`; authorization derives from membership rows, not editable user metadata.

- [ ] Write SQL tests for member read/write and cross-organization denial.
- [ ] Run tests and verify expected failure.
- [ ] Create migration via Supabase CLI, constraints, indexes and policies; pin/commit tool versions.
- [ ] Run migration and RLS tests against disposable local database; verify all pass and inspect advisors.
- [ ] Commit schema and policies.

### Task 3: Transactional stock ledger

**Files:** Create migration for `stock_balances`, `stock_movements`, `stock_reservations`, `inventory_adjustments`; create `supabase/tests/inventory.sql`; create `supabase/functions/inventory-command/index.ts`.

**Interfaces:** `apply_inventory_command(org_id, variation_id, warehouse_id, operation, quantity, idempotency_key, actor_id, reason)` returns movement ID and new available quantity; available = sellable physical minus active reservations. Use server authorization and an atomic database operation.

- [ ] Write tests for two competing final-unit sales, repeated idempotency key, transfer, adjustment reason and negative quantity denial.
- [ ] Run tests and verify expected failures.
- [ ] Implement constrained ledger, atomic command and authorized Edge Function wrapper.
- [ ] Run SQL and function tests; verify single sale succeeds and stock stays nonnegative.
- [ ] Commit ledger and commands.

### Task 4: Order lifecycle and restocking rules

**Files:** Create migration for `orders`, `order_items`, `order_events`; create `supabase/tests/order_lifecycle.sql`; create `src/features/orders/OrdersPage.tsx`.

**Interfaces:** `apply_order_event(org_id, channel, external_order_id, event_id, status, items)` is idempotent; reserve on eligible pending event, deduct on confirmed event, release on pre-shipment cancellation. Shipped cancellation/return requires explicit receipt and sellable condition before restock.

- [ ] Write tests for repeated event, pending to paid transition, pre-shipment cancellation and shipped return.
- [ ] Run tests and verify expected failures.
- [ ] Implement order transition rules and Portuguese order screen.
- [ ] Run order tests and component checks; verify state transitions.
- [ ] Commit lifecycle.

### Task 5: Listing mapping and stock UI

**Files:** Create migration for `marketplace_accounts`, `listings`, `listing_variations`, `listing_mappings`; create `src/features/inventory/InventoryPage.tsx`, `src/features/mappings/MappingPage.tsx`, `src/features/mappings/MappingPage.test.tsx`.

**Interfaces:** Unique `(organization_id, channel, account_id, external_listing_id, external_variation_id)` maps to one internal variation; multiple external variations may reference that internal variation. A listing keeps channel-specific price/status/title.

- [ ] Write tests for two channels linked to one SKU, duplicate mapping rejection, unmapped listing display and manual adjustment reason.
- [ ] Run tests and verify expected failures.
- [ ] Implement mapping constraints and Portuguese inventory/mapping screens.
- [ ] Run SQL/UI tests; verify balance shown consistently across both listings.
- [ ] Commit mapping and UI.

### Task 6: Foundation verification and handoff

**Files:** Create `README.md`, `docs/usuario/primeiros-passos.md`, `docs/architecture.md`, `.github/workflows/check.yml`.

**Interfaces:** CI runs typecheck, frontend tests, Rust checks and database tests on isolated test database; docs enumerate required environment values without secrets.

- [ ] Write end-to-end scenario for login, create SKU, adjust stock, map two channel listings and process order.
- [ ] Run scenario and verify expected failure before wiring remaining UI flow.
- [ ] Complete navigation, CI and documentation.
- [ ] Run entire suite and Windows target build where runner is available; report results and any unverified Windows behavior.
- [ ] Commit foundation and prepare next plan for live marketplace connectors.

## Subsequent plans

1. Mercado Livre connector: official OAuth, import, webhook, order ingestion, stock publish, reconciliation and error queue.
2. Shopee connector: authorized partner flow, equivalent synchronization and cross-channel propagation.
3. Pricing, listing management, Mercado Pago where needed, reporting and bulk operations.
4. Signed Windows releases and updater: decide private authorized download channel, test fresh install/update/recovery, publish policy manifest only after release verification.

Each subsequent plan must define its own files, API contracts, tests, access prerequisites and rollback checks after reviewing current official provider documentation.
