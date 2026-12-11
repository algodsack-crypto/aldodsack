# AlgoD Operational Interface Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rebuild the AlgoD ERP frontend into a modern, understandable operational interface while preserving all existing business behavior and essential controls.

**Architecture:** Introduce a small set of reusable interface primitives—icons, page headers, surfaces, status badges and table frames—then migrate the shell and feature pages onto them incrementally. Existing feature state, Supabase calls and handlers remain in their current modules; the redesign changes composition and presentation, not domain behavior.

**Tech Stack:** React 19, TypeScript, CSS custom properties, inline SVG, Vitest, Testing Library, Vite, Tauri 2.

**Spec:** `docs/superpowers/specs/2026-12-11-algod-operational-interface-redesign.md`

## Global Constraints

- Preserve every business rule, Supabase call, marketplace integration, route, permission, field, filter and essential action.
- Keep the application permanently dark and use the supplied AlgoD logo and approved forest/olive palette.
- Make structural changes to layout, navigation, page composition, forms, tables, status presentation and responsive behavior; a color-only refresh is not acceptable.
- Add no UI framework or remote asset dependency; icons must be local reusable React/SVG components.
- Keep Portuguese product copy and existing accessible names unless a clearer label is required without breaking tests or workflows.
- Preserve keyboard navigation, semantic landmarks, visible focus, reduced-motion behavior and WCAG AA contrast.
- Keep dense operational tables internally scrollable and all essential controls reachable at 1280x720, 1024x768 and 620 px wide.
- Do not change database schemas, Edge Functions, OAuth, synchronization rules, updater behavior or application version.

## Review Focus

- Long listing names, external IDs and row action groups must stay usable without creating application-level horizontal overflow; Task 4 tests the table frame and representative dense pages.
- Viewers and other restricted roles must see the same disabled/hidden navigation behavior after icon and shell changes; Task 2 retains and expands permission tests.
- Empty, loading and error states must remain understandable after content moves into panels; Tasks 3–5 retain existing messages and test representative states.
- Search, sort, pagination and searchable SKU/product controls must keep their values and handlers during form/table restructuring; Tasks 3–4 run the owning feature tests.
- Small desktop and mobile-width layouts must keep navigation, filters, primary actions and update-channel control reachable; Tasks 2 and 6 pin responsive contracts and inspect representative screens.

---

### Task 1: Shared Operational UI Primitives

**Files:**
- Create: `src/components/Icon.tsx`
- Create: `src/components/Icon.test.tsx`
- Create: `src/components/PageHeader.tsx`
- Create: `src/components/PageHeader.test.tsx`
- Create: `src/components/Surface.tsx`
- Create: `src/components/StatusBadge.tsx`
- Modify: `src/components/DataTable.tsx`
- Modify: `src/components/AppShell.test.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Produces: `Icon({ name, size?, decorative? })`, `PageHeader({ eyebrow, title, description?, actions?, meta? })`, `Surface({ title?, description?, actions?, className?, children })`, and `StatusBadge({ tone, children })`.
- Produces: `DataTable` with its existing props plus a consistent framed header/control/content/footer composition; no caller API break.

- [ ] **Step 1: Write failing primitive tests**

Add tests asserting that `Icon` renders a local SVG with either `aria-hidden` or an accessible label; `PageHeader` exposes one level-one heading, description and action slot; `Surface` uses a labelled section when titled; and `StatusBadge` includes text plus its semantic tone class.

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `npx vitest run src/components/Icon.test.tsx src/components/PageHeader.test.tsx --environment jsdom`

Expected: FAIL because the primitive modules do not exist.

- [ ] **Step 3: Implement the primitives and shared structural styles**

Implement typed components with no external dependencies. Add CSS for `.page-header`, `.surface`, `.surface-header`, `.status-badge`, `.toolbar`, `.table-frame` and local icon sizing. Refactor `DataTable` markup to use the table frame while preserving search, filters, sorting, pagination, caption and empty state behavior.

- [ ] **Step 4: Run primitive and shared-component tests**

Run: `npx vitest run src/components/Icon.test.tsx src/components/PageHeader.test.tsx src/components/AppShell.test.tsx --environment jsdom`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/Icon.tsx src/components/Icon.test.tsx src/components/PageHeader.tsx src/components/PageHeader.test.tsx src/components/Surface.tsx src/components/StatusBadge.tsx src/components/DataTable.tsx src/components/AppShell.test.tsx src/styles.css
git commit -m "feat: add operational interface primitives"
```

### Task 2: Modern Collapsible Application Shell

**Files:**
- Modify: `src/components/AppShell.tsx`
- Modify: `src/components/AppShell.test.tsx`
- Modify: `src/App.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes: `Icon`, `PageHeader` and existing `BrandLogo`.
- Produces: the unchanged `AppShell` public props with desktop collapsed state, narrow-screen drawer state, icon navigation and current-page context.

- [ ] **Step 1: Extend shell tests for the new navigation structure**

Add assertions for icon-labelled navigation items, a button named `Recolher menu`, persisted collapsed state, current-page title/context, narrow drawer state and unchanged organization/update-channel/sign-out controls. Retain existing role, focus and route-redirection assertions.

- [ ] **Step 2: Run the focused shell test and verify RED**

Run: `npx vitest run src/components/AppShell.test.tsx --environment jsdom`

Expected: FAIL because the current shell has no desktop collapse behavior, icon navigation or page context.

- [ ] **Step 3: Recompose `AppShell` without changing its business API**

Add route metadata for labels/icons, desktop collapse persistence under `algod-sidebar-collapsed`, an accessible collapse toggle and mobile overlay dismissal. Keep permission checks, route focus, update-channel storage, organization control, IA action and sign-out handlers unchanged. Replace the `home` placeholder in `App.tsx` with a structured landing surface using existing route navigation only where the current component interface permits it.

- [ ] **Step 4: Implement shell responsiveness and states**

Rewrite shell/topbar/sidebar CSS around expanded, collapsed and drawer modes. Ensure tooltips or visually available labels identify collapsed navigation items, focus remains visible, and the main area never gains shell-level horizontal overflow.

- [ ] **Step 5: Run shell tests and type checking**

Run: `npx vitest run src/components/AppShell.test.tsx src/design-system.test.ts --environment jsdom && npm run typecheck`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/components/AppShell.tsx src/components/AppShell.test.tsx src/App.tsx src/styles.css
git commit -m "feat: rebuild the application shell"
```

### Task 3: Dashboard, Catalog and Inventory Workflows

**Files:**
- Modify: `src/features/dashboard/DashboardPage.tsx`
- Modify: `src/features/dashboard/DashboardPage.test.tsx`
- Modify: `src/features/catalog/CatalogPage.tsx`
- Modify: `src/features/catalog/ProductEditor.tsx`
- Modify: `src/features/catalog/ProductEditor.test.tsx`
- Modify: `src/features/inventory/InventoryPage.tsx`
- Modify: `src/features/inventory/InventoryPage.test.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes: `PageHeader`, `Surface`, `StatusBadge` and existing feature state/handlers.
- Produces: structured KPI panels, catalog editor sections and inventory movement/history panels with unchanged data and submissions.

- [ ] **Step 1: Add failing structural assertions to feature tests**

Assert that dashboard metrics are grouped under a labelled overview; product editing exposes named `Informações básicas`, `Logística` and `Estoque e composição` sections while retaining every current field; inventory exposes separate labelled balance, movement, warehouse and history surfaces while retaining searchable SKU behavior.

- [ ] **Step 2: Run focused tests and verify RED**

Run: `npx vitest run src/features/dashboard/DashboardPage.test.tsx src/features/catalog/ProductEditor.test.tsx src/features/inventory/InventoryPage.test.tsx --environment jsdom`

Expected: FAIL on the new structural labels while existing behavior assertions remain green.

- [ ] **Step 3: Recompose dashboard and catalog**

Use `PageHeader` and `Surface` to separate filters, metrics, rankings, alerts and activity. Reorganize catalog creation/editing into responsive field grids and named sections without changing controlled values, validation or submit handlers.

- [ ] **Step 4: Recompose inventory**

Separate stock summary, balances, kit availability, movement, warehouse/location management and history filters into explicit surfaces. Keep all role checks, search controls, movement operations and history data unchanged.

- [ ] **Step 5: Run focused tests and type checking**

Run: `npx vitest run src/features/dashboard/DashboardPage.test.tsx src/features/catalog/ProductEditor.test.tsx src/features/inventory/InventoryPage.test.tsx --environment jsdom && npm run typecheck`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/features/dashboard/DashboardPage.tsx src/features/dashboard/DashboardPage.test.tsx src/features/catalog/CatalogPage.tsx src/features/catalog/ProductEditor.tsx src/features/catalog/ProductEditor.test.tsx src/features/inventory/InventoryPage.tsx src/features/inventory/InventoryPage.test.tsx src/styles.css
git commit -m "feat: redesign core operational workflows"
```

### Task 4: Orders, Marketplace Links, Listings and Pricing

**Files:**
- Modify: `src/features/orders/OrdersPage.tsx`
- Modify: `src/features/orders/OrdersPage.test.tsx`
- Modify: `src/features/mappings/MappingPage.tsx`
- Modify: `src/features/mappings/MappingPage.test.tsx`
- Modify: `src/features/listings/ListingsPage.tsx`
- Modify: `src/features/listings/ListingsPage.test.tsx`
- Modify: `src/features/pricing/PricingPage.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes: shared page, surface, badge and table-frame primitives.
- Produces: consistent marketplace workspaces with preserved searches, filters, row actions and linking behavior.

- [ ] **Step 1: Add failing workspace and dense-table assertions**

Assert labelled filter toolbars, a contained table frame, preserved search placeholders, unchanged mapping/link buttons, unchanged listing price/status buttons and readable empty states. Add a representative long-title row assertion proving the action control remains inside the table frame.

- [ ] **Step 2: Run focused tests and verify RED**

Run: `npx vitest run src/features/orders/OrdersPage.test.tsx src/features/mappings/MappingPage.test.tsx src/features/listings/ListingsPage.test.tsx --environment jsdom`

Expected: FAIL for the new structural wrappers while existing action assertions continue to identify the controls.

- [ ] **Step 3: Recompose marketplace pages**

Add consistent page headers, summary/action placement, filter toolbars, status badges and table frames. Keep every current column, ID, status, price field, row action, role gate and handler. Do not merge the distinct Pricing and Listings routes.

- [ ] **Step 4: Implement dense responsive table behavior**

Use sticky headers, bounded action columns, primary/secondary cell text and internal overflow. At narrow widths, stack filters and preserve table scrolling instead of hiding columns or buttons.

- [ ] **Step 5: Run focused tests and type checking**

Run: `npx vitest run src/features/orders/OrdersPage.test.tsx src/features/mappings/MappingPage.test.tsx src/features/listings/ListingsPage.test.tsx --environment jsdom && npm run typecheck`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/features/orders/OrdersPage.tsx src/features/orders/OrdersPage.test.tsx src/features/mappings/MappingPage.tsx src/features/mappings/MappingPage.test.tsx src/features/listings/ListingsPage.tsx src/features/listings/ListingsPage.test.tsx src/features/pricing/PricingPage.tsx src/styles.css
git commit -m "feat: modernize marketplace workspaces"
```

### Task 5: Synchronization, Integrations, Reports, Setup and Settings

**Files:**
- Modify: `src/features/sync/SyncPage.tsx`
- Modify: `src/features/sync/SyncPage.test.tsx`
- Modify: `src/features/integrations/IntegrationsPage.tsx`
- Modify: `src/features/integrations/IntegrationsPage.test.tsx`
- Modify: `src/features/reports/ReportsPage.tsx`
- Modify: `src/features/settings/SettingsPage.tsx`
- Modify: `src/features/setup/SetupPage.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes: all shared operational primitives.
- Produces: guided administration and synchronization pages with unchanged integration, retry, conflict, export, organization and account behavior.

- [ ] **Step 1: Add failing status and workflow assertions**

Assert a prominent integration health summary, labelled queue/history and conflict surfaces, status badges that retain readable text, numbered integration setup guidance, and separate profile/company/team settings surfaces. Keep existing credential, reconnect, retry, warehouse and permission assertions.

- [ ] **Step 2: Run focused tests and verify RED**

Run: `npx vitest run src/features/sync/SyncPage.test.tsx src/features/integrations/IntegrationsPage.test.tsx src/features/settings/SettingsPage.test.tsx --environment jsdom`

Expected: FAIL for new hierarchy assertions.

- [ ] **Step 3: Recompose synchronization and integrations**

Move health, pending work, history and conflicts into separate surfaces with consistent status treatments. Convert provider configuration into a clear sequence while preserving credentials, callback URL, account creation, reconnect, warehouse selection and deletion controls.

- [ ] **Step 4: Recompose reports, setup and settings**

Apply shared headers, toolbars, form grids and surfaces. Preserve export/pagination, organization setup, profile, company and team-management handlers and role restrictions.

- [ ] **Step 5: Run focused tests and type checking**

Run: `npx vitest run src/features/sync/SyncPage.test.tsx src/features/integrations/IntegrationsPage.test.tsx src/features/settings/SettingsPage.test.tsx src/features/reports/ReportsPage.test.tsx --environment jsdom && npm run typecheck`

Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/features/sync/SyncPage.tsx src/features/sync/SyncPage.test.tsx src/features/integrations/IntegrationsPage.tsx src/features/integrations/IntegrationsPage.test.tsx src/features/reports/ReportsPage.tsx src/features/settings/SettingsPage.tsx src/features/setup/SetupPage.tsx src/styles.css
git commit -m "feat: redesign administration and sync pages"
```

### Task 6: Responsive Contract and Whole-Application Verification

**Files:**
- Modify: `src/design-system.test.ts`
- Modify: `src/styles.css`
- Modify only for defects found: files owned by Tasks 1–5.

**Interfaces:**
- Consumes: the completed shell and migrated feature pages.
- Produces: a fully verified, responsive frontend with no intentional domain behavior changes.

- [ ] **Step 1: Replace palette-led design tests with structural contract tests**

Assert shell expanded/collapsed/drawer selectors, page-header and surface composition, field-grid behavior, sticky table headers, table-contained overflow, 1180/1024/760/620 px breakpoints, 40 px default controls, permanent dark tokens, visible focus and no decorative animation.

- [ ] **Step 2: Run the design contract and verify RED before final CSS completion**

Run: `npx vitest run src/design-system.test.ts --environment jsdom`

Expected: FAIL for any missing structural or responsive contract.

- [ ] **Step 3: Complete global responsive and accessibility styling**

Consolidate duplicated legacy rules, ensure feature grids stack predictably, keep action groups reachable, and remove obsolete selectors only after confirming no JSX caller remains. Preserve reduced-motion and high-contrast focus behavior.

- [ ] **Step 4: Run the complete automated suite**

Run: `npm test`

Expected: all Edge Function and frontend tests PASS.

- [ ] **Step 5: Run static, production and diff verification**

Run: `npm run lint && npm run build && git diff --check`

Expected: all commands exit 0; Vite produces the production bundle.

- [ ] **Step 6: Inspect representative screens locally**

Inspect login, home/dashboard, catalog editor, inventory, orders, mappings, listings, synchronization and integrations at 1920x1080, 1366x768, 1280x720, 1024x768 and 620 px wide. Verify visible hierarchy, permanent dark rendering, navigation behavior, contained table overflow, reachable controls, dialogs/toasts and keyboard focus. Do not publish or open a user preview unless requested.

- [ ] **Step 7: Commit verification fixes if needed**

```bash
git add src/design-system.test.ts src/styles.css <only-files-changed-by-verification>
git commit -m "fix: complete operational interface verification"
```

Skip the commit if verification requires no changes.
