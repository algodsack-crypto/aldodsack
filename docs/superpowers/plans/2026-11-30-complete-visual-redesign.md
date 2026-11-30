# Complete Visual Redesign Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Redesign every existing desktop screen with a unified white and moss-green visual system while preserving all behavior.

**Architecture:** Extend the existing React/Tauri frontend instead of introducing a parallel UI layer. Centralize visual decisions in `src/styles.css`, add only semantic classes/structure that shared styling cannot infer safely, and keep all backend/API contracts untouched.

**Tech Stack:** React 19, TypeScript, CSS custom properties, Vitest, Testing Library, Tauri 2.

**Spec:** User-supplied complete visual redesign requirements in the 2026-11-30 task.

## Global Constraints

- Preserve all features, business rules, APIs, routes, permissions, Supabase behavior and marketplace integrations.
- Use white/off-white surfaces and moss green branding with accessible semantic status colors.
- No animations, motion, glow, neon, glassmorphism, decorative gradients or oversized controls.
- Buttons use only compact small/medium sizes (30–40 px).
- Support desktop windows from 1280×720 through 1920×1080 and smaller resizable widths.
- Keep Portuguese copy, keyboard navigation, visible focus and screen-reader semantics.
- Do not add UI dependencies or change the database schema.

## Review Focus

- Dense tables at narrow desktop widths must scroll inside their region without scrolling the entire shell.
- Long Portuguese labels and action groups must wrap without clipping or creating oversized buttons.
- Light and dark themes must retain readable contrast and semantic status distinctions.
- Dialogs, toasts and update blockers must remain keyboard accessible and visible at 720 px height.
- Disabled and permission-restricted controls must remain recognizable without relying on color alone.

---

### Task 1: Design-system contract and tokens

**Files:**
- Create: `src/design-system.test.ts`
- Modify: `src/styles.css`

- [ ] Write source-level contract tests for required tokens, button sizes, focus treatment, theme palettes and motion prohibition.
- [ ] Run the focused test and confirm it fails against the old stylesheet.
- [ ] Replace the legacy stylesheet foundation with the tokenized moss-green design system.
- [ ] Run the focused test and confirm it passes.

### Task 2: Application shell and shared primitives

**Files:**
- Modify: `src/components/AppShell.tsx`
- Modify: `src/components/DataTable.tsx`
- Modify: `src/components/Dialog.tsx`
- Modify: `src/components/ToastProvider.tsx`
- Modify: `src/App.tsx`
- Test: `src/components/AppShell.test.tsx`

- [ ] Add tests for the branded shell structure, compact controls and accessible shared primitives.
- [ ] Add semantic classes and restrained decorative structure without changing navigation behavior.
- [ ] Verify shell, dialogs, tables, toasts and authentication states.

### Task 3: Full-screen coverage

**Files:**
- Modify only where needed: `src/features/**/*.tsx`
- Modify: `src/styles.css`

- [ ] Inventory all pages and make global selectors cover forms, fieldsets, tables, summaries, lists, cards, filters, pagination, empty/error/loading states and action groups.
- [ ] Add semantic classes only where destructive/secondary/status treatment cannot be inferred.
- [ ] Verify every route retains its existing actions and accessible labels.

### Task 4: Responsive and accessibility validation

**Files:**
- Modify: `src/styles.css`
- Modify targeted component tests where a real accessibility contract changes.

- [ ] Add responsive rules for 1280×720, 1366×768, 1440×900, 1920×1080 and narrow resizable windows.
- [ ] Verify focus, contrast, overflow, touch targets, reduced motion, dialogs and keyboard navigation.
- [ ] Run TypeScript, lint, component tests and production build.

### Task 5: Windows release

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `src-tauri/Cargo.toml`
- Modify: `src-tauri/Cargo.lock`
- Modify: `src-tauri/tauri.conf.json`

- [ ] Bump the desktop application to version 0.1.7.
- [ ] Run all frontend, database, Rust and release-contract verification.
- [ ] Publish through the existing GitHub/Supabase release workflow.
- [ ] Confirm the signed installer and automatic-update record are active.
