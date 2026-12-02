# ChatGPT AI Agent Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a controlled AI operations center that signs in with ChatGPT, uses eligible plan quota, discovers available models, reads operational data, and executes confirmed actions.

**Architecture:** A Tauri Rust authentication/inference boundary owns OAuth credentials in the OS credential vault and exposes only safe session/model/response DTOs. React provides settings, chat, and proposal-confirmation UI. Supabase stores organization-scoped non-secret conversations, proposals, execution outcomes, and audit records under RLS; existing trusted RPC/Edge Function operations remain the only write path.

**Tech Stack:** React 19, TypeScript, Tauri 2/Rust, OpenAI Sign in with ChatGPT OAuth + Responses API, Supabase/Postgres/RLS, Vitest, Rust tests, pgTAP.

**Spec:** `docs/superpowers/specs/2026-12-02-chatgpt-ai-agent-design.md`

## Global Constraints

- No API key and no local model.
- OAuth credentials stay per device in the Windows credential vault and never enter Supabase, frontend state, logs, or chat history.
- Read tools may run automatically; every write requires an exact preview and explicit confirmation.
- Never fall back silently to paid API usage.
- The AI inherits existing organization scope and RBAC and cannot access raw SQL, shell, service-role credentials, or provider secrets.
- Release through the existing signed automatic-updater workflow.

## Review Focus

- OAuth callback replay, state/nonce mismatch, or wrong host must fail closed.
- A stale or altered proposal must become unconfirmable rather than execute against changed data.
- Prompt-injection text from catalog/order/listing data must remain untrusted data and cannot authorize tools.
- Cross-organization identifiers and permissions must be rejected for reads and writes.
- Quota exhaustion, revoked tokens, unsupported models, and partial marketplace failures must preserve current data and show actionable recovery.

---

### Task 1: Device ChatGPT authentication boundary

**Files:**
- Create: `src-tauri/src/chatgpt_auth.rs`
- Create: `src/lib/chatgpt.ts`
- Modify: `src-tauri/src/main.rs`
- Modify: `src-tauri/Cargo.toml`
- Test: `src-tauri/src/chatgpt_auth.rs`

**Interfaces:**
- Produces Tauri commands `chatgpt_session`, `chatgpt_sign_in`, `chatgpt_disconnect`, `chatgpt_list_models` and safe `ChatGptSessionSummary`/`ChatGptModel` DTOs.
- Stores host/client/token material through a `CredentialStore` abstraction backed by the OS vault.

- [ ] Write failing Rust tests for PKCE/state/nonce validation, callback replay, sanitized summaries, refresh, disconnect, and no-token serialization.
- [ ] Run targeted Rust tests and observe failure.
- [ ] Implement the OAuth loopback flow, OIDC verification, encrypted credential persistence, refresh, model discovery, and commands.
- [ ] Run Rust tests and formatting until green.
- [ ] Commit the authentication boundary.

### Task 2: Cloud conversation, proposal, and audit model

**Files:**
- Create: `supabase/migrations/*_ai_controlled_agent.sql`
- Create: `supabase/tests/ai_controlled_agent.sql`

**Interfaces:**
- Produces RLS-protected `ai_conversations`, `ai_messages`, `ai_action_proposals`, and `ai_action_executions` plus RPCs for proposal lifecycle and exact confirmation.

- [ ] Write failing pgTAP tests for tenant isolation, RBAC, immutable proposal hashes, single confirmation, expiration, stale data, and audit completeness.
- [ ] Run database tests and observe failure.
- [ ] Implement schema, policies, constraints, indexes, and security-definer RPCs with explicit grants.
- [ ] Run database tests until green.
- [ ] Commit the persistence model.

### Task 3: Settings and navigation experience

**Files:**
- Create: `src/features/ai/ChatGptAccountSettings.tsx`
- Create: `src/features/ai/ChatGptAccountSettings.test.tsx`
- Modify: `src/features/settings/SettingsPage.tsx`
- Modify: `src/components/AppShell.tsx`
- Modify: `src/components/AppShell.test.tsx`
- Modify: `src/App.tsx`
- Modify: `src/lib/permissions.ts`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes Task 1 session/model commands.
- Produces route `ai`, footer button `IA`, account status/actions in Settings, and `ai:read`/`ai:operate` permission checks.

- [ ] Write failing UI tests for the button above Sair, login statuses, account switching, model discovery, permission visibility, and narrow-window accessibility.
- [ ] Run targeted Vitest and observe failure.
- [ ] Implement the route, settings section, safe session display, and design-system styles.
- [ ] Run targeted tests until green.
- [ ] Commit settings and navigation.

### Task 4: Chat inference and synchronized history

**Files:**
- Create: `src-tauri/src/chatgpt_inference.rs`
- Create: `src/features/ai/AiPage.tsx`
- Create: `src/features/ai/AiPage.test.tsx`
- Create: `src/features/ai/useAiConversation.ts`
- Modify: `src-tauri/src/main.rs`
- Modify: `src/App.tsx`

**Interfaces:**
- Produces `chatgpt_respond` and `chatgpt_cancel` commands with structured text/tool-call events.
- Persists only non-secret conversation content through Task 2 tables.

- [ ] Write failing Rust and UI tests for model selection, completion, cancellation, retry, quota/revocation errors, multi-device history, and untrusted operational content.
- [ ] Run targeted tests and observe failure.
- [ ] Implement Responses API requests using the selected eligible model, conversation UI, and Supabase history synchronization.
- [ ] Run targeted tests until green.
- [ ] Commit chat and history.

### Task 5: Read-only operational tools

**Files:**
- Create: `src/features/ai/toolCatalog.ts`
- Create: `src/features/ai/toolGateway.ts`
- Create: `src/features/ai/toolGateway.test.ts`

**Interfaces:**
- Consumes existing organization-scoped Supabase reads/RPCs.
- Produces typed read tools for catalog, inventory, orders, payments, listings, mappings, prices, synchronization, reports, and audit.

- [ ] Write failing tests for permission filtering, tenant rejection, bounded result sizes, PII minimization, and prompt-injection payloads.
- [ ] Run targeted tests and observe failure.
- [ ] Implement schemas, validators, result sanitization, and automatic read execution.
- [ ] Run targeted tests until green.
- [ ] Commit read tools.

### Task 6: Controlled write proposals and execution

**Files:**
- Create: `src/features/ai/ActionProposalPanel.tsx`
- Create: `src/features/ai/ActionProposalPanel.test.tsx`
- Create: `src/features/ai/actionExecutor.ts`
- Create: `src/features/ai/actionExecutor.test.ts`
- Modify: `src/features/ai/AiPage.tsx`

**Interfaces:**
- Consumes Task 2 proposal RPCs and existing trusted inventory/listing/pricing/mapping/sync operations.
- Produces preview-only write tools, confirmation UI, idempotent execution, verified readback, and audit outcomes.

- [ ] Write failing tests for no pre-confirmation writes, exact diff previews, RBAC, stale proposals, mass/destructive confirmation, idempotency, and partial failures.
- [ ] Run targeted tests and observe failure.
- [ ] Implement proposal creation, confirmation, current-state revalidation, trusted operation dispatch, result verification, and audit display.
- [ ] Run targeted tests until green.
- [ ] Commit controlled writes.

### Task 7: Integrated validation and signed release

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `src-tauri/Cargo.toml`
- Modify: `src-tauri/Cargo.lock`
- Modify: `src-tauri/tauri.conf.json`
- Modify: release notes/documentation as required by the existing workflow.

**Interfaces:**
- Produces the next signed stable Windows release and active updater record.

- [ ] Run the full Node/Vitest, pgTAP, lint, frontend build, Rust fmt/clippy/test, Tauri Windows build, security audit, and Edge Function verification suites.
- [ ] Perform an independent security/code review and fix Critical/Important findings.
- [ ] Bump one release version consistently across npm, Cargo, and Tauri.
- [ ] Commit and publish to `main` using the E-commerce GitHub connection.
- [ ] Monitor base verification, backend deployment, and Windows release workflows to success.
- [ ] Verify the migration, signed active release, updater visibility, and installed upgrade path without claiming a real ChatGPT login until the user completes OAuth.
