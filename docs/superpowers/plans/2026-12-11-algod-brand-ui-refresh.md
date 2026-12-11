# AlgoD Brand UI Refresh Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Deliver the approved permanent-dark AlgoD interface across the ERP while preserving every operational route, permission, field and essential action.

**Architecture:** Refine the existing React/Tauri UI rather than introducing a parallel interface. Add one reusable brand component and bundled transparent logo asset, remove theme switching, and express the remaining redesign through the shared CSS token/surface system plus minimal semantic markup changes.

**Tech Stack:** React 19, TypeScript, CSS custom properties, Vitest, Testing Library, Vite, Tauri 2.

**Spec:** `docs/superpowers/specs/2026-12-11-algod-brand-ui-refresh-design.md`

## Global Constraints

- Preserve all business rules, Supabase calls, marketplace integrations, routes, permissions, fields and essential actions.
- The application is permanently dark; do not read the operating-system theme or a saved theme preference.
- Use the supplied AlgoD cotton-flower artwork without redrawing or distorting it; a transparent-background derivative is approved.
- Bundle brand assets locally and never fetch them at runtime.
- Use deep forest surfaces, olive brand accents, warm-white text and semantic non-brand colors for success, warning, danger and information.
- Keep controls between 32 and 40 px, dense tables internally scrollable and the existing Portuguese copy intact.
- Add no UI framework, icon dependency, database migration, release/version change, decorative animation, glow or glassmorphism.
- Preserve keyboard navigation, semantic markup, visible focus, reduced-motion behavior and WCAG AA contrast.

## Review Focus

- A stored `app-theme=light` or light operating-system preference must never produce a light screen; Task 2 tests the permanent dark contract.
- The transparent logo must stay legible and undistorted in the top bar, authentication panel and narrow shell; Tasks 1–2 test its semantic rendering and CSS sizing.
- Long Portuguese labels, external IDs and dense action groups must remain visible without widening the full shell; Task 4 validates wrapping and contained table overflow.
- Every existing navigation/action control must retain its handler and permission behavior after markup changes; Tasks 2 and 4 run the existing component/feature suites.
- At 1280×720 and narrow resizable widths, top-bar controls, drawer navigation, dialogs and tables must remain reachable; Task 4 pins the breakpoints and performs viewport-oriented verification.

---

### Task 1: Bundled AlgoD Brand Asset and Component

**Files:**
- Create: `public/brand/algod-logo.png`
- Create: `src/components/BrandLogo.tsx`
- Create: `src/components/BrandLogo.test.tsx`

**Interfaces:**
- Consumes: the user-supplied AlgoD logo attachment and approved transparent-background treatment.
- Produces: `BrandLogo({ context?: 'shell' | 'auth' }: { context?: 'shell' | 'auth' }): JSX.Element`, rendering `/brand/algod-logo.png` with accessible name `AlgoD` and context classes.

- [ ] **Step 1: Write the failing component test**

Add tests named `renderiza a marca AlgoD com o arquivo local` and `oferece proporções próprias para cabeçalho e autenticação`. Assert that the image has accessible name `AlgoD`, source `/brand/algod-logo.png`, class `brand-logo`, and context class `brand-logo--shell` or `brand-logo--auth`.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npx vitest run src/components/BrandLogo.test.tsx --environment jsdom`

Expected: FAIL because `BrandLogo.tsx` does not exist.

- [ ] **Step 3: Prepare the asset and implement `BrandLogo`**

Create a transparent-background derivative of the supplied logo without changing the flower, linework or `AlgoD` wordmark. Save it as `public/brand/algod-logo.png`, then implement the typed component with default context `shell`, intrinsic `width`/`height`, `decoding="async"`, and no runtime network dependency.

- [ ] **Step 4: Run the focused test and verify GREEN**

Run: `npx vitest run src/components/BrandLogo.test.tsx --environment jsdom`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add public/brand/algod-logo.png src/components/BrandLogo.tsx src/components/BrandLogo.test.tsx
git commit -m "feat: add AlgoD brand asset"
```

### Task 2: Permanent-Dark Branded Application Shell

**Files:**
- Modify: `src/components/AppShell.tsx`
- Modify: `src/components/AppShell.test.tsx`
- Modify: `src/design-system.test.ts`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes: `BrandLogo` from Task 1 and the existing `AppShell` props/routes.
- Produces: the unchanged `AppShell` public props with an AlgoD lockup, no theme picker, and a permanent-dark token contract.

- [ ] **Step 1: Replace the theme-switching tests with failing permanent-dark tests**

In `AppShell.test.tsx`, replace `persiste tema e respeita preferência do sistema` with `mantém o ERP permanentemente escuro e preserva o canal de atualização`. Preload `localStorage.app-theme='light'`, render the shell, assert no control named `Tema`, assert the AlgoD image and descriptor `Gerenciador E-commerce`, then change `Canal de atualização` to `beta` and assert that persistence still works.

In `design-system.test.ts`, assert `color-scheme: dark`, the exact tokens `--color-canvas: #10150f`, `--color-surface: #182118`, `--color-surface-raised: #202b1f`, and absence of a light-theme selector/contract.

- [ ] **Step 2: Run the focused tests and verify RED**

Run: `npx vitest run src/components/AppShell.test.tsx src/design-system.test.ts --environment jsdom`

Expected: FAIL because the theme picker and light-first tokens still exist and the AlgoD logo is not mounted.

- [ ] **Step 3: Implement the permanent-dark shell**

Remove `ThemePreference`, `resolveTheme`, theme state, system-media lookup, `app-theme` persistence and the theme `<select>` from `AppShell.tsx`. Replace the temporary `EC` mark with `BrandLogo context="shell"`, render brand name `AlgoD` and descriptor `Gerenciador E-commerce`, and leave organization/update-channel/navigation logic unchanged.

In `styles.css`, make the dark forest palette the root contract, use olive `#7f913f` as the core accent, remove duplicate light/dark token branches, and style the compact logo lockup, top bar, sidebar, active navigation and focus treatment to match the approved mockup.

- [ ] **Step 4: Run focused tests and verify GREEN**

Run: `npx vitest run src/components/AppShell.test.tsx src/design-system.test.ts --environment jsdom`

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/components/AppShell.tsx src/components/AppShell.test.tsx src/design-system.test.ts src/styles.css
git commit -m "feat: apply permanent dark AlgoD shell"
```

### Task 3: Branded Authentication and Shared Operational Surfaces

**Files:**
- Modify: `src/App.tsx`
- Modify: `src/features/auth/Login.test.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes: `BrandLogo` from Task 1 and the permanent dark tokens from Task 2.
- Produces: the existing authentication flows inside a branded `auth-brand` header; no auth API or copy changes.

- [ ] **Step 1: Write the failing authentication branding test**

Extend `mostra o formulário de acesso em português` to assert one image named `AlgoD`, the visible descriptor `Gerenciador E-commerce`, and the existing email, password, submit and recovery controls. Add the same logo assertion for password-recovery mode through the existing recovery test path.

- [ ] **Step 2: Run the focused test and verify RED**

Run: `npx vitest run src/features/auth/Login.test.tsx --environment jsdom`

Expected: FAIL because the authentication panel has no brand header.

- [ ] **Step 3: Add the shared authentication brand header**

In `App.tsx`, create a small local `AuthPanel` wrapper that renders `BrandLogo context="auth"`, `AlgoD`, `Gerenciador E-commerce`, and its children. Use it for login, loading, missing-configuration and password-recovery states without moving or changing auth callbacks.

Refine `auth-panel`, forms, fieldsets, filters, controls, buttons, dialogs, toasts, alerts, status badges, empty states and cards in `styles.css` using the approved forest/olive hierarchy. Preserve every selector relied on by current components.

- [ ] **Step 4: Run authentication and shared-component tests**

Run: `npx vitest run src/features/auth/Login.test.tsx src/components/AppShell.test.tsx --environment jsdom`

Expected: PASS with all existing auth, dialog, toast, navigation and table behavior tests green.

- [ ] **Step 5: Commit**

```bash
git add src/App.tsx src/features/auth/Login.test.tsx src/styles.css
git commit -m "feat: brand authentication and shared surfaces"
```

### Task 4: Dense Tables, Feature Surfaces, and Responsive Coverage

**Files:**
- Modify: `src/styles.css`
- Modify only if shared selectors are insufficient: `src/features/dashboard/DashboardPage.tsx`
- Modify only if markup changes: `src/features/dashboard/DashboardPage.test.tsx`
- Test: existing `src/features/**/*.test.tsx`

**Interfaces:**
- Consumes: existing feature markup and all shared tokens/classes from Tasks 1–3.
- Produces: consistent dense styling for dashboard, catalog, inventory, orders, mappings, pricing, listings, synchronization, integrations, settings and AI at all supported widths.

- [ ] **Step 1: Extend the failing visual-contract test for dense and responsive surfaces**

In `design-system.test.ts`, assert the presence of responsive rules at `1180px`, `1024px`, `620px` and `max-height: 760px`; internal overflow on `.table-scroll`; compact cell/action sizing; long-text wrapping for `.mapping-table` and `.listings-table`; stacked filters on narrow screens; and no animation/transition introduction.

- [ ] **Step 2: Run the contract test and verify RED for the new requirements**

Run: `npx vitest run src/design-system.test.ts --environment jsdom`

Expected: FAIL on at least the newly specified permanent-dark responsive/density rules.

- [ ] **Step 3: Complete feature and responsive styling**

Refine table headers/rows, dashboard metric hierarchy, filters, integration cards, synchronization history, mapping/listing action columns, pagination, AI workspace and mobile/narrow-window stacking in `styles.css`. Keep table overflow inside `.table-scroll`, retain 32–40 px controls, and prevent top-bar labels/actions from clipping.

Only add semantic classes to `DashboardPage.tsx` if a global selector would accidentally affect another feature. Do not invent the mockup's sample data or remove any existing dashboard indicators, filters, alerts or activity.

- [ ] **Step 4: Run feature tests and verify behavior preservation**

Run: `npx vitest run src/features src/design-system.test.ts --environment jsdom --exclude '.worktrees/**'`

Expected: PASS with no missing control, route or behavior assertions.

- [ ] **Step 5: Run production checks**

Run: `npm run lint && npm run build`

Expected: both commands exit 0; Vite produces the production bundle. A chunk-size warning is acceptable if unchanged.

- [ ] **Step 6: Commit**

```bash
git add src/styles.css src/design-system.test.ts src/features/dashboard/DashboardPage.tsx src/features/dashboard/DashboardPage.test.tsx
git commit -m "feat: polish responsive operational surfaces"
```

### Task 5: Whole-Application Regression and Visual Acceptance

**Files:**
- Modify only for defects found: files already owned by Tasks 1–4.
- Verify: `src/**/*.test.ts`, `src/**/*.test.tsx`, production build output.

**Interfaces:**
- Consumes: the completed branded interface from Tasks 1–4.
- Produces: a verified branch with no intentional functional changes beyond permanent-dark theme behavior and brand presentation.

- [ ] **Step 1: Run the complete frontend suite without nested worktrees**

Run: `npx vitest run --environment jsdom --exclude '.worktrees/**'`

Expected: all current-project test files pass.

- [ ] **Step 2: Run static and production verification**

Run: `npm run lint && npm run build && git diff --check`

Expected: exit 0 for every command.

- [ ] **Step 3: Inspect representative screens**

Use a local test session or existing fixtures to inspect login, dashboard, catalog, inventory, orders, mappings, listings/pricing, synchronization and integrations at 1920×1080, 1366×768, 1280×720, 1024×768 and 620 px wide. Verify permanent dark rendering, logo proportions, reachable controls, contained table overflow, drawer behavior, dialogs/toasts and focus indicators. Do not publish or open a user preview unless requested.

- [ ] **Step 4: Compare essential control inventory**

Re-run the existing route/component tests and review changed JSX to confirm that every existing navigation item, form field and action handler remains present. Record any deliberate removal: only the theme picker and theme preference behavior are authorized.

- [ ] **Step 5: Commit any verification fixes**

```bash
git add <only-files-changed-by-verification>
git commit -m "fix: complete AlgoD interface verification"
```

Skip this commit when verification required no code changes.
