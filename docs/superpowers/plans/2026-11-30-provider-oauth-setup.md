# Provider OAuth Setup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make credentials and OAuth authorization work as a clear two-step flow for Mercado Livre, Shopee, and Mercado Pago.

**Architecture:** Preserve the existing Supabase Vault and Edge Function OAuth architecture. Correct the desktop workflow and readiness state so credentials, Shopee approval, and account authorization are represented separately.

**Tech Stack:** React, TypeScript, Vitest, Supabase/Postgres, Supabase Edge Functions, Tauri 2.

**Spec:** `docs/superpowers/specs/2026-11-30-provider-oauth-setup-design.md`

## Global Constraints

- Never expose persisted provider secrets.
- Preserve official provider endpoints and OAuth callbacks.
- Do not permit Shopee authorization before official application approval.
- Keep all interface text in Portuguese.

## Review Focus

- Switching providers while scrolled down must keep the relevant credential form visible in the logical flow.
- Mercado Pago must say Client ID and Client Secret, not generic labels.
- Saved Shopee credentials without approval must not be described as missing.
- Account creation must not lead users into a disabled dead end before credentials exist.
- OAuth failures must show actionable, provider-specific guidance without leaking responses.

---

### Task 1: Provider setup UI

**Files:**
- Modify: `src/features/integrations/IntegrationsPage.tsx`
- Test: `src/features/integrations/IntegrationsPage.test.tsx`

- [ ] Write failing tests for exact labels, readiness guidance, and disabled account creation.
- [ ] Run the focused tests and confirm the expected failures.
- [ ] Implement the ordered two-step provider setup.
- [ ] Run the focused tests and confirm they pass.

### Task 2: Provider readiness and diagnostics

**Files:**
- Modify: `src/features/integrations/IntegrationsPage.tsx`
- Test: `src/features/integrations/IntegrationsPage.test.tsx`

- [ ] Add tests distinguishing missing credentials, Shopee approval, and provider unavailability.
- [ ] Implement readiness derived from the secure configuration registry.
- [ ] Verify OAuth endpoints remain unchanged and run the full suite.

### Task 3: Release

**Files:**
- Modify: `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, `src-tauri/tauri.conf.json`

- [ ] Bump the patch version.
- [ ] Run all tests, lint, build, Rust formatting/checks, and release workflow tests.
- [ ] Publish the commit and confirm backend, Windows release, and release activation succeed.
