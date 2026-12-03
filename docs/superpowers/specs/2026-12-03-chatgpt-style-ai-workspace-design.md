# ChatGPT-style AI workspace design

## Intent

Turn the existing Central de IA into a focused chat workspace that feels familiar to ChatGPT users while preserving the E-commerce Manager's controlled operational actions.

## Goals

- Use an internal left sidebar with a compact **Novo chat** action, conversation search, chat history, rename and permanent delete.
- Use the remaining area for the selected conversation, with readable user/assistant messages and a composer fixed to the bottom.
- Put account authentication, connection status, model choice, refresh and operational-source controls behind a small settings button.
- Let each request use the existing AI analysis, read tools and controlled action proposals; writes still require an exact preview and explicit confirmation.
- Keep Portuguese text, moss-green identity, keyboard access and common resizable Windows layouts.

## Non-goals and constraints

- Do not copy ChatGPT trademarks, proprietary icons or decorative effects.
- Do not change OAuth, quota usage, provider endpoints, RBAC, audit, Supabase tenant isolation or automatic updates.
- Do not allow prompts to bypass controlled confirmations.
- Deleting a chat is permanent and requires an explicit confirmation showing the conversation title. Its messages and proposals are removed through existing database cascades and RLS.

## Chosen approach

The selected approach is a faithful chat-oriented layout inside the existing application shell. A secondary option—keeping the current administrative sections stacked vertically—was rejected because it would remain visually unlike ChatGPT and waste workspace.

## Interaction model

- The conversation sidebar remains visible on normal desktop widths and becomes a compact drawer on narrow windows.
- The selected chat exposes a small contextual menu for rename and delete.
- Empty state invites the user to start a conversation.
- The settings button opens a compact panel instead of navigating away for ordinary model/source settings; account authorization can still open the full Settings page when required.
- Operational action proposals appear inline with the relevant conversation response, without hiding their exact parameters or confirmation controls.
- Sending a message creates a conversation automatically when none is selected, then streams and displays the answer in the main pane.

## Validation

Add UI and database tests for layout, new chat, selection, search, rename, permanent deletion with confirmation, tenant/RBAC protection, settings panel, model selection, message flow, inline proposals, keyboard navigation and narrow desktop behavior. Run the full frontend, database, Rust and Windows release checks before publishing the next signed stable update.
