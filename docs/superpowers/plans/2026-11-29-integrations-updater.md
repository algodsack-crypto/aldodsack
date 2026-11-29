# Marketplace Integrations and Updater Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add secure marketplace connection infrastructure, a tested Mercado Livre connector, a gated Shopee connector contract, and signed Windows update infrastructure.

**Architecture:** Supabase Edge Functions own OAuth secrets, provider tokens, callbacks, webhooks, queues and marketplace writes. The Tauri client uses its Supabase session and only calls authorized functions. The updater uses Tauri signatures, a private Supabase Storage bucket, an authenticated feed and a separate compatibility policy.

**Tech Stack:** Tauri 2, React, TypeScript, Rust, Supabase PostgreSQL/Auth/Edge Functions/Storage, GitHub Actions, official Mercado Livre/Mercado Pago and Shopee APIs.

**Spec:** `docs/superpowers/specs/2026-11-28-ecommerce-design.md`

## Global Constraints

- All user-facing copy is Brazilian Portuguese.
- Use only GitHub `algodsack-crypto/aldodsack` and Supabase `hjtdappsrhbxgjzeexdd`.
- Provider secrets, refresh tokens, service keys and publishing keys never enter the desktop bundle or logs.
- Central inventory remains the source of truth.
- Provider events and writes are idempotent, tenant scoped, queued and auditable.
- Marketplace write paths stay disabled until the corresponding approved app credentials and smoke tests exist.
- Shopee request signatures and payloads remain feature gated until checked against the authenticated official BR app documentation.
- Windows update artifacts are immutable, signed, private and offered through short-lived URLs.

## Review Focus

- Two refresh workers handling a single-use refresh token: one rotation wins and no token is lost.
- A cross-tenant callback or webhook: no account, order, token or listing is disclosed or modified.
- A duplicated/out-of-order order event: stock changes once and converges after reconciliation.
- A stale warehouse version or API 429: write is retried safely without double-decrementing stock.
- A mandatory update with unavailable artifact: client retains recovery/login path and never loops destructive installs.

---

### Task 1: Integration security and job foundation

**Files:**
- Create: `supabase/migrations/*_integration_foundation.sql`
- Create: `supabase/functions/_shared/integrations/*.ts`
- Create: `supabase/tests/integration_foundation.sql`
- Create: `src/features/integrations/IntegrationsPage.tsx`
- Test: `src/features/integrations/IntegrationsPage.test.tsx`

**Interfaces:**
- Produces tenant-scoped marketplace accounts, encrypted-token references, OAuth transactions, webhook inbox, sync jobs, sync attempts and audit records.
- Produces `claim_sync_jobs(worker_id, limit)` and idempotent event insert contracts.

- [ ] Write failing SQL/UI tests for tenant isolation, state expiry/replay, duplicate webhook events, job claiming and Portuguese connection states.
- [ ] Verify RED.
- [ ] Implement migrations, RLS, queue contracts, shared redaction/error helpers and UI.
- [ ] Run SQL/UI suites and verify GREEN.
- [ ] Commit.

### Task 2: Mercado Livre OAuth and synchronization adapter

**Files:**
- Create: `supabase/functions/mercado-livre-oauth/index.ts`
- Create: `supabase/functions/mercado-livre-webhook/index.ts`
- Create: `supabase/functions/marketplace-worker/providers/mercado-livre.ts`
- Create: `supabase/functions/marketplace-worker/index.ts`
- Test: adjacent `*.test.mjs` files and SQL fixtures.

**Interfaces:**
- OAuth uses server-side state, PKCE S256, exact HTTPS redirect and serialized refresh rotation.
- Webhook stores a durable idempotent event before returning.
- Adapter reads seller identity, items/variations, orders and stock; write commands require an explicit enabled capability and read-back verification.

- [ ] Write failing tests for state mismatch/replay, code exchange, lost refresh response, duplicate/out-of-order notifications, stale warehouse version, 429 and read-back mismatch.
- [ ] Verify RED.
- [ ] Implement OAuth callbacks, token rotation, webhook ingestion and provider adapter against mocked official contracts.
- [ ] Run tests and verify GREEN; leave live writes disabled.
- [ ] Commit.

### Task 3: Shopee gated connector

**Files:**
- Create: `supabase/functions/shopee-oauth/index.ts`
- Create: `supabase/functions/shopee-push/index.ts`
- Create: `supabase/functions/marketplace-worker/providers/shopee.ts`
- Test: adjacent contract tests.

**Interfaces:**
- Produces a disabled-by-default connector whose host, signature inputs, scopes and mutation schemas are server configuration.
- Refuses production authorization and writes until `contract_verified_at`, approved permissions and environment-specific credentials exist.

- [ ] Write failing tests proving unverified contracts cannot authorize, accept Push or write stock/price.
- [ ] Verify RED.
- [ ] Implement authorization transaction, token storage/rotation interfaces and provider contract boundary using fixtures.
- [ ] Run tests and verify GREEN.
- [ ] Commit.

### Task 4: Signed Windows updater and release registry

**Files:**
- Modify: `src-tauri/Cargo.toml`, `src-tauri/src/main.rs`, `src-tauri/tauri.conf.json`
- Create: `src/features/update/*`
- Create: `supabase/migrations/*_release_registry.sql`
- Create: `supabase/functions/windows-updates/index.ts`
- Create: `.github/workflows/release-windows.yml`
- Test: policy/feed, UI and configuration tests.

**Interfaces:**
- Authenticated feed returns 204 or signed Tauri update JSON with a short-lived private Storage URL.
- Policy returns channel, latest version, minimum supported version, effective time and message.
- Client offers optional updates and blocks incompatible versions while retaining login/retry/recovery.

- [ ] Write failing tests for optional/mandatory/offline states, unauthorized feed, malformed SemVer, missing artifact, wrong architecture and failed promotion.
- [ ] Verify RED.
- [ ] Add Tauri updater capability/config, release registry, feed/policy functions, UI and protected Windows release workflow.
- [ ] Run tests/build checks and verify GREEN; document signing and Authenticode prerequisites.
- [ ] Commit.

### Task 5: Integrated verification and deployment handoff

**Files:**
- Create: `docs/integrations/*.md`
- Modify: `README.md`, `.github/workflows/check.yml`
- Create: end-to-end mocked marketplace and updater scenarios.

**Interfaces:** CI verifies connector contracts, token redaction, webhook/job idempotency, central-stock propagation and update policy.

- [ ] Write failing integrated scenarios.
- [ ] Verify RED.
- [ ] Complete CI and Portuguese operator/developer documentation.
- [ ] Run full tests, typecheck, web build and available native checks.
- [ ] Commit and perform independent whole-branch review.

## External activation gates

- Mercado Livre: verified Brazilian app, App ID/secret, exact HTTPS redirect, notification URL, seller consent and representative MLB listing tests.
- Mercado Pago: product app and seller permission only if payment-level reconciliation is enabled.
- Shopee: approved Brazil developer profile/app/category, Partner ID/Key, redirect/Push URLs and authenticated confirmation of all v2 contracts.
- Updater: generated Tauri production signing key, Authenticode provider, protected GitHub release secrets, private Storage bucket and validated Windows baseline installer.
