# Chat-only AI Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reduce the Central de IA to conversations, messages, settings and a plain message composer.

**Architecture:** Remove operational controls and proposal rendering from `AiPage`; keep the underlying backend dormant for compatibility. Every page-originated send supplies empty context, no sources and controlled actions disabled.

**Tech Stack:** React 19, TypeScript, Vitest, Tauri 2.

**Spec:** `docs/superpowers/specs/2026-12-05-chat-only-ai-design.md`

## Global Constraints

- Preserve conversation history, settings, model selection, streaming, retry, cancel and persistence.
- Do not delete database objects, provider integrations or audited backend safety code.
- Keep the Portuguese white/moss-green interface and keyboard accessibility.
- Publish as the next stable patch through the existing automatic updater.

## Review Focus

- A normal message must never attach operational tools or context.
- Retry must remain possible without reintroducing removed controls.
- Existing action proposals must not appear in the chat-only interface.
- Viewer/read-only behavior must remain unchanged.
- Narrow-window composer and chat history must remain usable.

---

### Task 1: Plain chat composer

**Files:**
- Modify: `src/features/ai/AiPage.tsx`
- Modify: `src/features/ai/AiPage.test.tsx`
- Modify: `src/styles.css` only if obsolete layout rules require cleanup

**Interfaces:**
- Keeps `useAiConversation.send(profileId, model, draft, '', [], false, repeat, recover)`.
- Removes `ActionProposals` from the AI page without changing its backend implementation.

- [ ] Add failing UI tests proving only the message field and chat actions remain and sends have no operational tools/context.
- [ ] Run focused tests and confirm RED against the current operational composer.
- [ ] Remove source selection, quick actions, context, controlled-action opt-in, proposal rendering and operational status chrome.
- [ ] Update obsolete operational UI tests while preserving chat lifecycle coverage.
- [ ] Run focused tests, full Node/Vitest, typecheck, lint and production build.
- [ ] Commit and prepare the next patch release.
