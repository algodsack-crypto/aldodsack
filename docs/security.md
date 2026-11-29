# Security guide

## Trust model

Assume the desktop and network are untrusted. Authorize every critical action in Postgres or an Edge Function. The publishable key is public by design; `service_role`, provider secrets, refresh tokens and signing keys must never enter the frontend.

## Complete secret inventory

| Secret or variable | Consumer/location | Setup and rotation rule |
| --- | --- | --- |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY` | Platform-provided Edge Function environment; service role also in protected release environment | Do not manually copy service role to the desktop. Rotate through Supabase and update the protected GitHub release secret |
| `SUPABASE_DB_URL` | ML OAuth, MP OAuth and marketplace worker database client | Edge secret; use the approved direct/pooler connection, rotate database password and redeploy all consumers together |
| `ML_CLIENT_ID`, `ML_CLIENT_SECRET`, `ML_REDIRECT_URI` | Mercado Livre OAuth/webhook/worker shared configuration | One official app per environment; rotate secret in provider + Edge secret, redeploy, reconnect controlled account |
| `ML_ENCRYPTION_KEY` | Encryption/decryption of Mercado Livre token ciphertext | Edge secret shared by OAuth and worker. Rotation requires an explicit decrypt/re-encrypt migration; replacing it alone makes stored tokens unreadable |
| `ML_WORKER_KEY` | Bearer contract between `sync-scheduler` and `marketplace-worker` | Generate random high entropy once per environment. Both functions receive the same `ML_WORKER_KEY` because Edge secrets are project-wide; rotate both through one project secret/redeploy and verify scheduler→worker |
| `MP_CLIENT_ID`, `MP_CLIENT_SECRET`, `MP_REDIRECT_URI` | Mercado Pago OAuth and worker | One official app per environment; rotate and reconnect through controlled acceptance |
| `MP_ENCRYPTION_KEY` | Mercado Pago token ciphertext | Same re-encryption warning as `ML_ENCRYPTION_KEY`; never replace without migration |
| `MP_WEBHOOK_SECRET` | Mercado Pago webhook signature verification | Rotate in provider and Edge secret during a controlled overlap/window; verify valid and invalid signatures |
| `SYNC_SCHEDULER_KEY` | Public scheduler endpoint, Edge secret and Vault `sync_scheduler_key`/previous key | The deploy script automatically rotates this independent key, installs cron, health-checks, finalizes or rolls back. Do not set it manually during normal deploy |
| `SHOPEE_PARTNER_ID`, `SHOPEE_PARTNER_KEY`, `SHOPEE_REDIRECT_URI`, `SHOPEE_PUSH_SECRET` | Reserved intended Shopee adapter contract | Current runtime consumes none of these. Do not configure until approval, exact official contract implementation and review; Shopee is an external gate plus a code gap |
| `VITE_SUPABASE_URL`, `VITE_SUPABASE_PUBLISHABLE_KEY` | Desktop build | Public values only; project URL and publishable key must refer to the same environment |
| `SUPABASE_ACCESS_TOKEN`, `SUPABASE_DB_PASSWORD` | Protected GitHub backend deployment environment | Rotate in Supabase/GitHub together; workflow must never echo them |
| `SUPABASE_SERVICE_ROLE_KEY` | Protected GitHub release environment | Used to upload/promote private updater artifacts; never frontend/source |
| `TAURI_UPDATER_PUBLIC_KEY` | Compiled desktop updater verification | Public half only; change with a coordinated client/key transition |
| `TAURI_SIGNING_PRIVATE_KEY`, `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Protected GitHub Windows release environment | Never Supabase/source. Rotate with a documented signing transition and prior-client compatibility plan |
| Provider access/refresh tokens | Encrypted private database schemas referenced by opaque IDs | Created by OAuth, never manually copied, logged or exposed to browser |

Store manual Edge secrets in a temporary `0600` env file and use the current Supabase CLI `secrets set --env-file` contract. Never print values, use shell tracing, pass values directly in arguments, commit the file or retain it after setup. Verification checks names/status and controlled behavior only—not values.

The scheduler and worker use the same ML_WORKER_KEY. `ML_WORKER_KEY` and `SYNC_SCHEDULER_KEY` are deliberately different: the first authenticates scheduler calls to the worker; the second authenticates cron/deploy calls to the scheduler. The backend deploy automatically rotates only `SYNC_SCHEDULER_KEY`. Provider credentials, encryption keys and `ML_WORKER_KEY` are manual environment prerequisites and external gates.

Rotate immediately after suspected exposure. Revoke provider grants, replace the server secret, redeploy, invalidate old scheduler/release material where supported, and audit recent events. Never paste secrets into chat or issue trackers.

## OAuth and webhooks

- Use exact HTTPS redirect URLs registered in each provider application.
- State is random, hashed, expiring and single-use; Mercado Pago uses PKCE.
- Validate provider ownership after token exchange and before every resource mutation.
- Webhooks enforce method, body-size limits, timestamp/signature rules and replay/idempotency keys before persistence.
- OAuth callbacks and public webhooks use `verify_jwt=false` only because provider/browser callbacks cannot carry a Supabase user JWT; each endpoint implements its own authentication contract.
- Never invent Shopee signing or endpoints. The current scaffold is unavailable until the approved official contract is recorded.

## Data and authorization checklist

- RLS enabled on every exposed table; grants are explicit.
- Organization IDs participate in foreign keys and uniqueness constraints.
- No authorization from `user_metadata`; business roles live in database membership rows.
- `SECURITY DEFINER` functions fix `search_path`, revoke `PUBLIC`, check actor/scope and expose only required signatures.
- Direct client writes are denied for inventory, orders, financials, mappings, prices, listings and sync state.
- External JSON has type/size validation and sanitized errors.
- Monetary values are integer minor units; quantities and versions are bounded.
- Bulk/destructive changes require preview and explicit confirmation.
- Logs and audit messages must not contain authorization headers, tokens, secrets or raw sensitive payloads.
- CSP allows only the dedicated E-commerce Supabase origin; object/base/form injection is blocked.

## Supply chain and CI

Dependencies are locked. CI runs `npm ci`, high-severity npm audit, TypeScript/lint, Edge Function discovery, JavaScript/component/provider suites, PostgreSQL/RLS/concurrency/upgrade suites, Rust formatting/Clippy/tests and Windows native compilation. Gitleaks runs in a pinned digest container without network.

Before release:

```bash
npm run test:security
npm run lint
npm run verify:functions
npm test
npm run test:db
```

## Incident response

1. Pause the affected connection/worker or release channel without editing ledger history.
2. Revoke/rotate credentials in the provider, Supabase and GitHub environment.
3. Preserve audit, inbox, dead-letter and GitHub Actions evidence.
4. Determine affected organizations and time window; do not include secrets in the incident record.
5. Reconcile central state against provider reads, resolving conflicts through audited controls.
6. Restore or roll forward from a verified backup/release; document the acceptance test before re-enabling.

See [marketplace integrations](integrations/marketplaces.md), [database/RLS](database-and-rls.md) and [backup/recovery](backup-recovery.md).
