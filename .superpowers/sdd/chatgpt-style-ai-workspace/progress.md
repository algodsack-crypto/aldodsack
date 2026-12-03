# SDD ledger — plan: docs/superpowers/plans/2026-12-03-chatgpt-style-ai-workspace.md

Baseline: isolated linked worktree `/workspace/aldodsack-oauth-fix/.worktrees/chatgpt-ai`, branch `feat/chatgpt-ai`; 96 Edge tests and 213 Vitest tests passed, 2 Vitest tests skipped.

## Pre-flight conflict scan

| Tasks | Producer / consumer | Finding / ruling |
| --- | --- | --- |
| 1 → 2 | Task 1 adds `manage('delete', ..., expectedId)`; Task 2 consumes it from the sidebar confirmation | Clean; capture the selected ID before opening confirmation so a later selection change cannot retarget deletion. |
| 1 → 3 | Task 1 changes `AiPage` tests/hook; Task 3 continues the same page and settings integration | Clean; preserve Task 1 deletion behavior while extracting settings. |
| 1 → 4 | Task 1 adds migration/pgTAP; Task 4 runs the integrated database suite and releases it | Clean; release gate must include the new pgTAP file. |
| 2 → 3 | Task 2 creates the two-pane shell; Task 3 moves settings and proposals inside it | Clean; Task 2 owns layout, Task 3 owns compact settings and proposal placement. |
| 2 → 4 | Task 2 changes React/CSS; Task 4 validates frontend/Tauri and releases it | Clean. |
| 3 → 4 | Task 3 completes UI behavior; Task 4 validates and releases it | Clean. |
| 1 self-check | Deletion tests, RPC and hook path align | Clean; RPC is tenant-scoped and must refuse shared/viewer/cross-tenant deletion. |
| 2 self-check | Sidebar tests align with component and page/CSS files | Clean; narrow behavior is structural CSS, not animation. |
| 3 self-check | Settings tests align with compact settings and existing callbacks | Clean; no OAuth/model/source semantics change. |
| 4 self-check | Version files and validation/release steps align | Clean; patch release will be 0.2.2 unless a newer remote version appears before publication. |

Global constraints confirmed: preserve OAuth, plan usage, RBAC, audit, tenant isolation, controlled confirmations, Portuguese moss-green identity, no proprietary assets or animation, exact-ID deletion confirmation, and resizable Windows accessibility.

## Tasks

- Task 1: complete (commits 6c4309f..f9e68a9, review clean; focused pgTAP 12/12, focused Vitest 29/29, full npm and database suites passed)
- Task 2: fix round 1/5 (2 addressed, 2 open — successful rename/delete focus restoration; open drawer resize isolation; commits 62d22c2..9fe171a)
- Task 2: fix round 2/5 (2 addressed, 0 open; commits 9fe171a..5dc4830)
- Task 2: complete (commits f9e68a9..5dc4830, review clean)
- Task 3: fix round 1/5 (2 addressed, 0 open; commits b9ca230..7483e4f; focused Vitest 52/52, full suite 96 backend and 240 frontend passed, 2 frontend skipped)
- Task 3: complete (commits 5dc4830..7483e4f, review clean)
- Task 4: fix round 1/5 (1 addressed, 0 open — restored all 11 tracked SDD artifacts; commits 8e0f6d4..103cf42)
- Task 4: complete (commits 7483e4f..103cf42, local validation and review clean)
- Final review fix wave: complete (1 Important addressed, 0 open; commit 37532b5; focused 46/46 and full npm suite 96 backend + 242 frontend passed, 2 skipped; scoped re-review clean)
- Publication: pending controller push/deploy/signed Windows release verification.
