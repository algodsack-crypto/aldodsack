# Chat-only AI Design

## Intent

Simplify the AI workspace so it behaves only as a conversational chat. Keep conversation history, new/rename/delete chat, account/model settings, streaming, retry, cancel and message sending.

## Removed from the AI interface

- Operational-source selection.
- Inventory/order quick actions.
- Free-form operational context.
- Controlled-action preparation and proposal panels.
- Tool-call and operational-analysis status chrome.

The existing backend tables and safety code remain intact for compatibility, but the chat page must always send with no operational context, no selected sources and controlled actions disabled.

## Approach

Prefer a UI-only capability reduction: remove the operational controls and proposal rendering from `AiPage`, while retaining the underlying audited code for safe rollback and data compatibility. Deleting the backend feature set would create unnecessary database and migration risk.

## Validation

Tests must prove the removed controls are absent and a normal message is sent without tools, operational context or controlled actions. Existing conversation, settings, streaming, retry, cancel and persistence behavior must remain green.
