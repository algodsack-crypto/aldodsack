# Marketplace integration runbook

## Capability model

Each account declares granular capabilities such as `catalog.read`, `orders.read`, `stock.read`, `stock.write`, `price.read`, `price.write`, `listing.create`, `listing.edit`, `shipping.read`, `returns.read`, `payments.read` and `payments.refund`. UI controls and workers both enforce them. Provider names never imply global capabilities.

The shared contract requires organization/account ownership, cursor pagination, idempotency, typed sanitized errors, bounded payloads, rate-limit hints and read-after-write/webhook confirmation. Central stock remains authoritative unless an audited conflict is resolved otherwise.

## Secret and registration rules

For every environment, create a distinct provider application and register its exact HTTPS callback/push URLs. Put client/partner secrets only in Supabase Edge Function secrets. Put no token or secret in the desktop, source, seed, issue or chat. After rotation, revoke the old provider grant and reconnect in staging before production.

Public callback functions have Supabase JWT verification disabled only where the provider/browser cannot supply a user JWT. They must still validate state/signature/timestamp/ownership themselves.

Required manual Edge secret names are `SUPABASE_DB_URL`; `ML_CLIENT_ID`, `ML_CLIENT_SECRET`, `ML_REDIRECT_URI`, `ML_ENCRYPTION_KEY`, `ML_WORKER_KEY`; and `MP_CLIENT_ID`, `MP_CLIENT_SECRET`, `MP_REDIRECT_URI`, `MP_ENCRYPTION_KEY`, `MP_WEBHOOK_SECRET`. Platform-provided `SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` remain server-only. Follow the exact setup/rotation order in [development](../development.md#safe-secret-setup-order) and the inventory in [security](../security.md#complete-secret-inventory).

## Mercado Livre

Implemented code includes OAuth state/callback, encrypted token reference, account ownership, seller catalog/order reads, stock variants/warehouse handling, price/status/listing edits, webhook inbox, rate-limit classification and read-after-write confirmation.

Activation checklist:

1. Create an official Mercado Livre application for the target environment.
2. Register the callback URL ending in `/functions/v1/mercado-livre-oauth` and the official notification URL ending in `/functions/v1/mercado-livre-webhook`, following the current provider console contract.
3. Store the application credentials as Edge Function secrets using the names expected by those functions; inspect the deployed function configuration before setting them because names are code contracts, not user data.
4. Connect a controlled seller from **Integrações**; verify returned seller identity and discovered capabilities.
5. Import a small catalog, link one SKU, then test order ingestion, stock write/read-back, price/listing edit, cancellation/return/refund and webhook replay.
6. Confirm 429 retry behavior and disconnect/revoke behavior before wider enablement.

Production remains externally unverified until this controlled test passes with owner-provisioned credentials.

## Mercado Pago

Mercado Pago is a separate financial adapter. OAuth uses PKCE; webhooks validate HMAC/timestamp/replay; payment/refund reads normalize integer minor units and reject ownership mismatch. The user must explicitly link each Mercado Pago account to one ML/Shopee marketplace account. Order associations are created idempotently and ambiguous references fail closed. Chargebacks without an explicit full reversal become review items rather than captured payments.

Activation checklist:

1. Create a distinct official Mercado Pago application and register `/functions/v1/mercado-pago-oauth` plus `/functions/v1/mercado-pago-webhook` exactly as required by the current dashboard.
2. Store client credentials and webhook secret in Supabase Edge Function secrets, never in Vite variables.
3. Connect from **Integrações** and choose the corresponding marketplace account for orders.
4. In a controlled test, send pending→approved, partial/full refund, replay and invalid-signature events; verify payment totals and that refunds do not restore stock.
5. Confirm disconnect removes derived links while retaining audit evidence.

Production remains externally unverified until the controlled payment/refund webhook test passes.

## Shopee v2 adapter and external gate

The repository contains a complete, fail-closed Shopee v2 adapter in code:

- signed OAuth, one-time state, encrypted token refresh/disconnect and verified Push replay protection;
- resumable catalog/order/payment/shipping/return ingestion through the common provider contract;
- reconciliation-safe stock/price operations and exactly-once listing creation;
- account diagnostics and capability gates in the Portuguese UI.

The adapter is not activated merely by deploying it. The approved regional host, partner credentials, callback/push registration and scopes must come from the owner's current official Open Platform account. Without them, OAuth and every write fail closed.

The required secret names are `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY`, `SHOPEE_REDIRECT_URI`, `SHOPEE_API_HOST`, `SHOPEE_ENCRYPTION_KEY` and `SHOPEE_PUSH_SECRET`. Populate them only after official approval and exact callback/push registration. Approval, security review and controlled tests remain the external gate.

After the owner obtains Shopee Open Platform partner approval:

1. Obtain the official current regional contract and a dedicated test shop. Record API version, host, Partner ID, redirect/push URLs, approved scopes, signing algorithm/canonical string, timestamp tolerance, pagination, token refresh and rate limits.
2. Have the exact contract/security design reviewed before code changes. Store Partner Key only in Supabase secrets.
3. Verify the deployed adapter fixtures against the current official contract and granted scopes; update only if the provider contract changed.
4. Run signatures, replay, pagination, ownership, 429/backoff, idempotency, mappings and read-after-write tests against the dedicated shop.
5. Activate writes only after controlled catalog/order/stock reconciliation succeeds. Until then, keep the account disconnected and capabilities empty.

Official partner approval, credentials and live validation are external blockers; the end-to-end adapter itself is code-complete and reported in the [completion matrix](../completion-matrix.md).

## Operations

- Webhook/poll events are idempotent; never delete duplicate evidence to force a retry.
- Ordinary jobs/payload references retain 90 days; dead letters/conflicts 365 days.
- Use **Sincronização** for retry/conflict resolution. Do not directly update queue/stock tables.
- Provider errors shown to users are sanitized. Keep raw secrets and authorization headers out of logs.
- Reconcile every connection after credential rotation, incident recovery or prolonged outage.
