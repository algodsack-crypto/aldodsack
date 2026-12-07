# Mercado Livre Warehouse Mapping Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Map each Mercado Livre seller warehouse to the ERP Principal warehouse so every ordinary listing linked to one SKU publishes the same central stock while Full inventory remains untouched.

**Architecture:** Add a Mercado Livre provider read contract for authoritative User Product locations, expose it through a protected Edge Function that discovers and persists mappings, and teach reconciliation jobs to resolve the saved external location before writing. A focused React control in the connected Mercado Livre account card displays the mapping, auto-confirms a unique seller warehouse, and requires an explicit choice when several exist.

**Tech Stack:** React 19, TypeScript 5.9, Supabase Edge Functions/Deno, PostgreSQL, Node test runner, Vitest/Testing Library, Tauri desktop shell.

**Spec:** `docs/superpowers/specs/2026-12-07-mercado-livre-warehouse-mapping-design.md`

## Global Constraints

- Change stock only; never change listing price, title, images, description, or publication status.
- Only Mercado Livre locations whose type is exactly `seller_warehouse` are writable.
- Full/fulfillment locations are read-only and must never be persisted in `ml_private.locations`.
- Auto-map only when discovery returns exactly one distinct writable seller warehouse.
- When more than one writable location exists, require the user to select one before stock writes resume.
- Multiple ordinary listings linked to one SKU receive the same central quantity; quantities are never added together.
- Authenticate every request and verify organization membership plus the integration permission before reading or saving mappings.
- Never return provider tokens, refresh tokens, application secrets, or encrypted credential material to the frontend.
- Do not add dependencies or alter the existing React, Supabase, marketplace worker, or Tauri architecture.
- Verify every stock write by reading the authoritative Mercado Livre location after the write.

## Review Focus

- A connected account with no mapped ordinary User Product must return a clear `no_writable_location` state and perform no writes; Task 2 pins this.
- Duplicate locations returned by several listings must collapse by `(store,node)` without summing their quantities; Task 2 pins this.
- A stale or foreign `(store,node)` submitted by the client must be revalidated against the provider and rejected; Task 2 pins this.
- A reconciliation job for Full or for an unmapped seller warehouse must fail closed without falling back to the first location; Task 3 pins this.
- A mapping save followed by two listings for one SKU must enqueue both listings with the same current ERP quantity; Tasks 2 and 3 pin this.

---

### Task 1: Authoritative Mercado Livre Location Discovery

**Files:**
- Modify: `supabase/functions/marketplace-worker/providers/mercado-livre.ts`
- Test: `supabase/functions/marketplace-worker/providers/mercado-livre.test.mjs`

**Interfaces:**
- Consumes: Mercado Livre `/items/{listingId}` and `/user-products/{productId}/stock` responses through the provider's existing authenticated `request` helper.
- Produces: `api.warehouseLocations(listingId: string, variationId?: string): Promise<{ product: string; locations: Array<{ type: string; store: string; node: string; quantity: number }> }>`.

- [ ] **Step 1: Write failing provider tests for normalized warehouse discovery**

  Add tests proving that `warehouseLocations` selects the variation's own `user_product_id`, normalizes numeric IDs to strings, preserves `seller_warehouse` and fulfillment rows for display, rejects malformed quantities/identifiers, and rejects a User Product that does not belong to the requested listing or variation.

- [ ] **Step 2: Run the focused provider tests and confirm the new contract is missing**

  Run: `node --test supabase/functions/marketplace-worker/providers/mercado-livre.test.mjs`

  Expected: FAIL because `api.warehouseLocations` is not defined.

- [ ] **Step 3: Implement `warehouseLocations` using the existing ownership checks and request helper**

  Resolve the authoritative User Product from the item or selected variation, fetch its stock document, validate every returned location, and return normalized values without writing anything.

- [ ] **Step 4: Run the focused provider tests**

  Run: `node --test supabase/functions/marketplace-worker/providers/mercado-livre.test.mjs`

  Expected: PASS.

- [ ] **Step 5: Commit the provider contract**

  ```bash
  git add supabase/functions/marketplace-worker/providers/mercado-livre.ts supabase/functions/marketplace-worker/providers/mercado-livre.test.mjs
  git commit -m "feat: discover Mercado Livre stock locations"
  ```

### Task 2: Protected Mapping Service and Immediate Reconciliation Queue

**Files:**
- Create: `supabase/functions/mercado-livre-warehouses/index.ts`
- Create: `supabase/functions/mercado-livre-warehouses/runtime.ts`
- Create: `supabase/functions/mercado-livre-warehouses/runtime.test.mjs`
- Create: `supabase/migrations/20261207190000_ml_warehouse_mapping.sql`
- Modify: `scripts/verify-edge-functions.mjs`
- Test: `tests/foundation/database.sh`

**Interfaces:**
- Consumes: Task 1 `api.warehouseLocations(...)`, `ml_private.snapshots`, `listing_mappings`, `marketplace_accounts`, `public.warehouses`, `ml_private.locations`, encrypted account credentials, and the existing verified Supabase session pattern from `mercado-livre-oauth/runtime.ts`.
- Produces: `warehouseHandler(request: Request, dependencies: WarehouseDependencies): Promise<Response>` accepting `{ org, account, action: 'status' | 'save', warehouse?: string, store?: string, node?: string }` and returning `{ warehouse, locations, mapping, mode }`, where `mode` is `mapped | auto_mapped | selection_required | no_writable_location`.
- Produces: `ml_private.save_stock_location(org uuid, account uuid, warehouse uuid, store text, node text, eligible_mappings jsonb)` which replaces the account/warehouse mapping atomically and queues current reconciliation work only for provider-validated ordinary listing/variation pairs.

- [ ] **Step 1: Write failing service tests for authentication and tenant isolation**

  Cover missing/invalid JWT, mismatched session claims, non-member users, users without integration permission, a foreign account, and ensure all failures return 401/403/404 without querying provider credentials or exposing secrets.

- [ ] **Step 2: Write failing discovery and save tests**

  Prove that status collapses duplicate `(store,node)` locations across listings, never sums quantities, labels Full as read-only, returns `no_writable_location` for zero seller warehouses, auto-saves exactly one seller warehouse, requires selection for several, and revalidates a submitted location against live provider data before saving.

- [ ] **Step 3: Write failing database migration assertions**

  Extend `tests/foundation/database.sh` to assert that `save_stock_location` rejects a foreign warehouse/account, blank location IDs, malformed or foreign `eligible_mappings`, replaces the prior mapping atomically, and creates or resets one pending reconciliation job per eligible ordinary listing using the current summed ERP balance as each job's `desired_quantity`. Prove an omitted Full listing receives no job.

- [ ] **Step 4: Run focused tests and confirm failure**

  Run: `node --test supabase/functions/mercado-livre-warehouses/runtime.test.mjs && npm run test:db`

  Expected: FAIL because the function, handler, and migration do not exist.

- [ ] **Step 5: Implement the secure Edge Function runtime**

  Reuse the OAuth runtime's JWT/session validation and organization authorization shape; load per-organization ML credentials from the vault, refresh an expiring token, discover locations only from listings owned by the selected account, and return sanitized labels/IDs/quantities.

- [ ] **Step 6: Implement the atomic mapping function and queue behavior**

  Persist only the provider-revalidated `seller_warehouse` selection, choose the existing ERP warehouse named `Principal` case-insensitively for auto-mapping, use an explicitly supplied organization warehouse for manual mapping, and pass only listing/variation pairs whose live User Product exposes the selected seller location to `save_stock_location`, leaving Full listings out of the queue.

- [ ] **Step 7: Register the Edge Function with repository verification**

  Add its entrypoint to the function verification script, following the same self-authenticated function convention as the OAuth functions.

- [ ] **Step 8: Run focused service and database tests**

  Run: `node --test supabase/functions/mercado-livre-warehouses/runtime.test.mjs && npm run test:db && npm run verify:functions`

  Expected: PASS.

- [ ] **Step 9: Commit the mapping service**

  ```bash
  git add supabase/functions/mercado-livre-warehouses supabase/migrations/20261207190000_ml_warehouse_mapping.sql tests/foundation/database.sh scripts/verify-edge-functions.mjs
  git commit -m "feat: map Mercado Livre seller warehouses"
  ```

### Task 3: Reconciliation Through the Saved External Location

**Files:**
- Modify: `supabase/functions/marketplace-worker/runtime.ts`
- Test: `supabase/functions/marketplace-worker/runtime.test.mjs`
- Test: `supabase/functions/marketplace-worker/providers/mercado-livre.test.mjs`

**Interfaces:**
- Consumes: Task 2 mapping rows from `ml_private.locations`; the latest item snapshot's `payload.product` or variation `user_product_id`; existing reconciliation jobs containing `organization_id`, `account_id`, `variation_id`, `external_listing_id`, and `external_variation_id`.
- Produces: `resolveMercadoLivreStockTarget(db, job): Promise<{ product: string; store: string; node: string; variation?: string }>` used by `workReconciliation` before `api.stock(...)`.

- [ ] **Step 1: Write failing reconciliation target tests**

  Test an item-level User Product, a variation-level User Product, two ordinary listings sharing one variation/SKU, no mapping, an ambiguous/missing product snapshot, and a fulfillment-only snapshot. Assert the two ordinary jobs resolve the same saved location and desired ERP quantity, while unsupported cases fail with `unmapped_location` without calling `api.stock`.

- [ ] **Step 2: Run the focused worker tests and confirm failure**

  Run: `node --test supabase/functions/marketplace-worker/runtime.test.mjs`

  Expected: FAIL because `resolveMercadoLivreStockTarget` is missing and reconciliation still passes only the variation.

- [ ] **Step 3: Implement target resolution and fail-closed reconciliation**

  Resolve the authoritative product from the latest owned item snapshot, join the job's account and ERP warehouse to exactly one `ml_private.locations` row, pass `{ product, store, node, variation }` to `api.stock`, and classify missing/ambiguous mappings as non-retryable configuration failures.

- [ ] **Step 4: Preserve provider readback verification**

  Add/adjust the provider test proving the PUT uses only the selected `seller_warehouse`, leaves a simultaneous fulfillment row unchanged, then refetches that exact `(store,node)` and rejects a mismatched observed quantity.

- [ ] **Step 5: Run worker and provider tests**

  Run: `node --test supabase/functions/marketplace-worker/runtime.test.mjs supabase/functions/marketplace-worker/providers/mercado-livre.test.mjs`

  Expected: PASS.

- [ ] **Step 6: Commit mapped reconciliation**

  ```bash
  git add supabase/functions/marketplace-worker/runtime.ts supabase/functions/marketplace-worker/runtime.test.mjs supabase/functions/marketplace-worker/providers/mercado-livre.test.mjs
  git commit -m "fix: reconcile stock through mapped ML warehouse"
  ```

### Task 4: Mercado Livre Warehouse Control in Integrations

**Files:**
- Create: `src/features/integrations/MercadoLivreWarehouseControl.tsx`
- Create: `src/features/integrations/MercadoLivreWarehouseControl.test.tsx`
- Modify: `src/features/integrations/IntegrationsPage.tsx`
- Modify: `src/features/integrations/IntegrationsPage.test.tsx`

**Interfaces:**
- Consumes: Task 2 Edge Function response and the connected ML account's `organizationId`/`account.id`.
- Produces: `MercadoLivreWarehouseControl({ organizationId, accountId, disabled, onMessage }: Props)` with the visible heading `Depósito de estoque`, mapping status, compact selector/save action, retry state, and read-only Full rows.

- [ ] **Step 1: Write failing component tests for all mapping modes**

  Assert a unique seller warehouse is displayed as auto-mapped to Principal; multiple seller warehouses show a required selector and disabled save until selection; an existing mapping can be changed; Full is marked `Somente leitura (Full)` and cannot be selected; loading, backend error, empty, and successful save states remain keyboard accessible.

- [ ] **Step 2: Run focused UI tests and confirm failure**

  Run: `npx vitest run --environment jsdom src/features/integrations/MercadoLivreWarehouseControl.test.tsx src/features/integrations/IntegrationsPage.test.tsx`

  Expected: FAIL because the component and account-card section do not exist.

- [ ] **Step 3: Implement the focused control**

  Invoke `mercado-livre-warehouses` with `status` on mount and `save` on submit, keep button sizing within the shared small/medium system, show textual state in addition to color, and never render or accept credentials.

- [ ] **Step 4: Mount it only for connected Mercado Livre accounts**

  Pass `organizationId` through `AccountList` and render the control below the ML connection details; keep disconnected accounts and all Shopee/MP cards unchanged.

- [ ] **Step 5: Run focused UI tests**

  Run: `npx vitest run --environment jsdom src/features/integrations/MercadoLivreWarehouseControl.test.tsx src/features/integrations/IntegrationsPage.test.tsx`

  Expected: PASS.

- [ ] **Step 6: Commit the integration UI**

  ```bash
  git add src/features/integrations/MercadoLivreWarehouseControl.tsx src/features/integrations/MercadoLivreWarehouseControl.test.tsx src/features/integrations/IntegrationsPage.tsx src/features/integrations/IntegrationsPage.test.tsx
  git commit -m "feat: configure ML stock warehouse"
  ```

### Task 5: Full Verification, Deployment, and Real Listing Readback

**Files:**
- Modify only if failures reveal a defect in files owned by Tasks 1-4.

**Interfaces:**
- Consumes: the completed mapping service, worker reconciliation, UI control, and production Supabase/GitHub release workflow.
- Produces: deployed schema/functions, a confirmed mapping for the ERP Principal warehouse, and readback evidence for ordinary listing `MLB5006030777` without modifying Full listing `MLB5139675593`.

- [ ] **Step 1: Run all local quality gates**

  Run: `npm test && npm run typecheck && npm run lint && npm run build && npm run verify:functions`

  Expected: all tests pass, TypeScript and lint report no errors, and the production frontend build completes.

- [ ] **Step 2: Run desktop/backend checks**

  Run: `cargo check --manifest-path src-tauri/Cargo.toml`

  Expected: PASS.

- [ ] **Step 3: Review the diff for scope and secrets**

  Run: `git diff --check && git status --short && git diff --stat HEAD~4..HEAD`

  Expected: no whitespace errors, no credentials/tokens, and changes limited to stock-location mapping, reconciliation, UI, tests, and documentation.

- [ ] **Step 4: Deploy migration and Edge Functions**

  Apply `20261207190000_ml_warehouse_mapping.sql`, deploy `mercado-livre-warehouses`, then deploy the updated `marketplace-worker` using the existing production project and secret configuration.

- [ ] **Step 5: Verify the live mapping and stock fan-out**

  Confirm the account maps one writable Mercado Livre seller warehouse to ERP `Principal`; enqueue reconciliation; verify `MLB5006030777` reads the ERP quantity from the selected `(store,node)`; verify every other ordinary listing linked to the same SKU reports that same quantity; verify `MLB5139675593` Full quantity is unchanged.

- [ ] **Step 6: Verify sale convergence without fabricating a production sale**

  Using an existing order/webhook fixture or safe staging event, prove one sale decrements the ERP SKU once and creates reconciliation for every ordinary linked listing with the same new quantity. Do not place or cancel a real customer order.

- [ ] **Step 7: Publish and record evidence**

  Push the reviewed commits to the existing release branch/main workflow, record the deployed function versions and test counts, and report any external Mercado Livre limitation instead of claiming completion when live readback is unavailable.
