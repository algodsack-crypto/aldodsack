# Task 2 Report — Chat-oriented workspace shell

## Status

Complete. Task 2 is implemented on `feat/chatgpt-ai` after Task 1 commit `f9e68a9`.

## RED evidence

Tests were written before the corresponding implementation and run with:

```bash
npx vitest run --environment jsdom src/features/ai/AiConversationSidebar.test.tsx src/features/ai/AiPage.test.tsx
```

Expected RED results:

- `AiConversationSidebar.test.tsx` failed to resolve `./AiConversationSidebar` because the component did not exist.
- The workspace integration test failed at `.ai-workspace` because the old page had no two-pane workspace shell.
- Result: 2 failed test files; the existing `AiPage` suite had 1 expected failing workspace test and 28 passing tests.

Proposal association was also verified with a dedicated RED run after removing the conversation filter:

```bash
npx vitest run --environment jsdom src/features/ai/AiPage.test.tsx -t "mostra somente propostas operacionais da conversa selecionada"
```

Expected RED result: the Beta proposal remained visible while Alpha was selected. Result: 1 failed test, 29 skipped.

## Implementation summary

- Added a compact internal conversation sidebar with “Novo chat”, search, history, active state, and contextual rename, archive, and permanent-delete actions.
- Added exact-title delete confirmation that captures the conversation ID and invokes Task 1 through `manage('delete', '', capturedId)`.
- Added accessible labels to icon-only controls and an accessible narrow-window drawer toggle.
- Rebuilt `AiPage` as a two-pane workspace with a conversation header, flexible scrolling message/proposal region, and bottom composer.
- Scoped operational proposals to the selected conversation and remounted proposal state when selection changes.
- Added responsive white/off-white and moss-green styling without animation, gradients, proprietary assets, or oversized controls.
- Preserved account/model controls, history refresh, archive, streaming, retry, operational sources, controlled actions, and viewer restrictions.

## Changed files

- `src/features/ai/AiConversationSidebar.tsx` — new conversation sidebar and confirmation dialogs.
- `src/features/ai/AiConversationSidebar.test.tsx` — focused sidebar behavior and accessibility tests.
- `src/features/ai/AiPage.tsx` — two-pane workspace integration and proposal scoping.
- `src/features/ai/AiPage.test.tsx` — workspace and selected-conversation proposal coverage.
- `src/styles.css` — desktop workspace and narrow drawer layout.

## Commands and results

```text
npx vitest run --environment jsdom src/features/ai/AiConversationSidebar.test.tsx
PASS — 1 file, 5 tests

npx vitest run --environment jsdom src/features/ai/AiPage.test.tsx -t "mostra somente propostas operacionais da conversa selecionada"
PASS — 1 test, 29 skipped

npm run typecheck && npx vitest run --environment jsdom src/features/ai/AiConversationSidebar.test.tsx src/features/ai/AiPage.test.tsx
PASS — typecheck; 2 files, 35 tests

npm run lint
PASS

npm run build
PASS — Vite production build completed

npm test
PASS — 96 backend tests; 222 frontend tests passed, 2 skipped
```

## Commit SHA

- Implementation: `f9ccbd633b5575a4197b345c18cdc4e08c4ed94e`

## Concerns

- Vite retains the existing warning that one minified bundle exceeds 500 kB.
- The full jsdom suite emits the existing `Not implemented: navigation to another Document` notice; the suite still exits successfully.
- Review was self-performed because the task explicitly prohibited subagents.

## Fix round 1

### Status

Complete. All four findings in `task-2-review.md` were fixed without discarding the interrupted worktree changes.

### RED → GREEN evidence

- Captured rename identity: temporarily removing captured-ID resolution made `renomeia somente a conversa capturada quando a seleção muda antes de salvar` fail because Alpha remained unchanged; restoring the fix passed the test.
- Dialog keyboard containment: temporarily removing the shared focus trap made both dialog keyboard tests move focus to inert background content; restoring the trap passed both tests.
- Narrow drawer isolation: the new keyboard regression first failed because background content was not inert; focus entry, containment, Escape, and restoration then passed.
- Full-shell isolation: the expanded regressions first failed because controls outside `.ai-workspace` remained exposed; ancestor-aware isolation then passed for dialogs and the drawer.
- Latest-request-wins proposals: temporarily removing the request revision guard made the older deferred response replace `Proposta mais recente`; restoring the guard passed the race test.

### Fix summary

- Rename now carries the dialog's captured conversation ID through the sidebar, page callback, and hook authorization/mutation target.
- Rename and delete dialogs move focus inside, trap forward/reverse Tab, close with Escape, isolate the surrounding shell with `inert`/`aria-hidden`, and restore focus to the trigger or current-conversation fallback.
- The narrow history drawer now enters focus at its first control, traps focus, closes with Escape or selection, isolates the surrounding shell, and restores focus to its toggle.
- Proposal reads use a monotonically increasing revision so only the newest in-flight request can update proposal or error state.
- Regression coverage now drives captured rename behavior, real keyboard traversal, drawer focus behavior, full-shell isolation, and out-of-order proposal responses.

### Verification

```text
npm run typecheck && npx vitest run --environment jsdom src/features/ai/AiConversationSidebar.test.tsx src/features/ai/AiPage.test.tsx
PASS — typecheck; 2 files, 40 tests

npm run lint
PASS

npm run build
PASS — Vite production build completed

npm test
PASS — 96 backend tests; 227 frontend tests passed, 2 skipped
```

### Review

Author self-review found no remaining Critical, High, Medium, or Low findings. No subagent was dispatched, as required.

### Concerns

- Vite retains the existing warning that one minified bundle exceeds 500 kB.
- The full jsdom suite retains the existing `Not implemented: navigation to another Document` notice and exits successfully.

## Fix round 2 of 5

### Status

Complete. Both Important findings from the round-2 re-review were fixed with operation-level and breakpoint regressions.

### RED → GREEN evidence

```text
npx vitest run --environment jsdom src/features/ai/AiConversationSidebar.test.tsx src/features/ai/AiPage.test.tsx -t "redimensionar para desktop|restaura foco em controle habilitado|restaura foco na conversa habilitada"
RED — 3 failed: successful rename and delete left focus on <body>; resizing an open drawer to 801px left aria-expanded="true".
GREEN — 3 passed, 40 skipped.
```

### Fix summary

- Rename and delete dialogs now await the real `manage()` mutation and refresh before closing.
- Post-dialog restoration accepts only connected, enabled focus targets; deleted triggers fall back to the enabled active conversation.
- Drawer state now follows the same 800px breakpoint as CSS through `matchMedia` plus resize handling.
- Crossing to desktop closes the drawer, clears `inert`/`aria-hidden`, and focuses the visible active conversation instead of the hidden drawer toggle.

### Commands and results

```text
npx vitest run --environment jsdom src/features/ai/AiConversationSidebar.test.tsx src/features/ai/AiPage.test.tsx
PASS — 2 files, 43 tests

npm run typecheck
PASS

npm run lint
PASS

npm run build
PASS — Vite production build completed

npm test
PASS — 96 backend tests; 230 frontend tests passed, 2 skipped
```

### Review and concerns

- Author self-review found no remaining finding in the requested round-2 scope; no subagent was dispatched.
- Vite retains the existing minified chunk-size warning.
- The full jsdom suite retains the existing `Not implemented: navigation to another Document` notice and exits successfully.
