# ChatGPT-style AI Workspace Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the stacked Central de IA interface with a ChatGPT-style conversation workspace, compact settings, and safe permanent chat deletion.

**Architecture:** Keep `useAiConversation` as the state/inference boundary and split presentation into a conversation sidebar, message workspace, compact settings panel, and composer. Add one tenant-scoped RPC for permanent deletion so database cascades remove messages and action records without granting direct table deletion.

**Tech Stack:** React 19, TypeScript, CSS, Vitest, Supabase/Postgres/RLS, Tauri 2.

**Spec:** `docs/superpowers/specs/2026-12-03-chatgpt-style-ai-workspace-design.md`

## Global Constraints

- Preserve ChatGPT OAuth, eligible plan usage, RBAC, audit, tenant isolation and controlled write confirmation.
- Keep all interface text in Portuguese and retain the white/moss-green design system.
- Do not copy ChatGPT trademarks, proprietary assets, animation or decorative effects.
- Permanent deletion requires the exact selected conversation and explicit user confirmation.
- Support resizable Windows layouts without hiding the composer or operational confirmations.

## Review Focus

- Deleting or renaming while selection changes must never target a different conversation.
- A shared conversation or revoked operator must remain non-deletable.
- Empty history and a first message must create/select a chat without losing the message.
- Narrow windows must keep history, settings, composer and confirmation controls reachable by keyboard.
- Operational proposals must stay associated with the selected conversation and retain exact previews.

---

### Task 1: Permanent conversation deletion

**Files:**
- Create: `supabase/migrations/20261203000000_ai_delete_conversation.sql`
- Create: `supabase/tests/ai_delete_conversation.sql`
- Modify: `tests/foundation/database.sh`
- Modify: `src/features/ai/useAiConversation.ts`
- Test: `src/features/ai/AiPage.test.tsx`

**Interfaces:**
- Produces RPC `ai_delete_conversation(org uuid, conversation uuid) returns boolean`.
- Extends `manage(action: 'create'|'rename'|'archive'|'delete', title?: string, expectedId?: string)`.

- [ ] Add failing pgTAP tests for owner deletion, cascading messages/proposals/executions, cross-tenant denial, shared-thread denial, viewer denial and stale ID safety.
- [ ] Run the focused database test and confirm failure before the migration exists.
- [ ] Implement the locked security-definer RPC with explicit grants and live membership checks.
- [ ] Add failing hook/UI tests proving delete passes the captured selected ID and refreshes selection only after success.
- [ ] Implement the `delete` management path through the RPC without direct client table deletion.
- [ ] Run focused database and Vitest tests until green, then commit.

### Task 2: Chat-oriented workspace shell

**Files:**
- Create: `src/features/ai/AiConversationSidebar.tsx`
- Create: `src/features/ai/AiConversationSidebar.test.tsx`
- Modify: `src/features/ai/AiPage.tsx`
- Modify: `src/features/ai/AiPage.test.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Consumes `threads`, `selected`, `manage`, `select`, `busy` and `writable` from `useAiConversation`.
- Produces a two-pane `.ai-workspace` with desktop sidebar and narrow-window drawer.

- [ ] Write failing UI tests for compact new-chat, search, selection, active state, contextual rename/delete, exact-title confirmation, empty state, keyboard labels and narrow layout classes.
- [ ] Implement the sidebar and confirmation dialog; permanent delete calls `manage('delete', '', capturedId)` only after confirmation.
- [ ] Restructure `AiPage` so messages occupy the main pane, the composer remains at the bottom and the existing manager shell remains unchanged.
- [ ] Add design-system CSS for desktop and narrow widths without transitions, oversized controls or horizontal shell scrolling.
- [ ] Run focused tests and production build, then commit.

### Task 3: Compact settings and inline operations

**Files:**
- Create: `src/features/ai/AiChatSettings.tsx`
- Create: `src/features/ai/AiChatSettings.test.tsx`
- Modify: `src/features/ai/AiPage.tsx`
- Modify: `src/features/ai/ActionProposalPanel.tsx`
- Modify: `src/styles.css`

**Interfaces:**
- Settings receives account/connection/model data and model/source/action callbacks.
- Composer owns per-message sources, operational context and controlled-action toggle.

- [ ] Write failing tests for the small accessible settings button, connection/account status, model selection, refresh, full-authentication link and focus return on close.
- [ ] Move account/model controls into a compact dialog or side panel while leaving message-specific sources and controlled-action choice beside the composer.
- [ ] Render action proposals within the selected conversation workspace without changing exact preview/confirmation behavior.
- [ ] Verify send, retry, cancel, quota recovery, streaming and proposal execution tests, then commit.

### Task 4: Integrated validation and signed release

**Files:**
- Modify: `package.json`
- Modify: `package-lock.json`
- Modify: `src-tauri/Cargo.toml`
- Modify: `src-tauri/Cargo.lock`
- Modify: `src-tauri/tauri.conf.json`

**Interfaces:**
- Produces the next signed stable Windows version and active updater record.

- [ ] Run full Node/Vitest, secret scan, lint, function verification, production build, pgTAP, Rust fmt/clippy/test and Windows build checks.
- [ ] Review the whole change for tenant isolation, captured-ID deletion, accessibility and controlled-action regressions; fix Critical/Important findings.
- [ ] Bump one patch version consistently across npm, Cargo and Tauri.
- [ ] Publish to `main`, wait for base verification, backend deployment and signed Windows release to succeed.
- [ ] Verify the active Supabase release and public installer before reporting completion.
