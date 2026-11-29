# Troubleshooting

## Desktop cannot connect

- Confirm `.env` contains the E-commerce project HTTPS URL and a public `sb_publishable_` key.
- Rebuild after changing Vite variables; they are compiled into the frontend.
- Confirm the CSP in `src-tauri/tauri.conf.json` permits exactly that Supabase origin.
- A service-role key must not be used to “fix” client access. Inspect RLS/grants instead.

## Login or organization is missing

- Confirm the Auth user has a `profiles` row and an `organization_members` row.
- Refresh the session after invitation/role changes.
- Verify the selected organization in the top bar. Routes are recomputed per active organization; unauthorized pages redirect to a safe route.
- Run the RLS suites before changing a policy.

## Stock command fails

- **Saldo insuficiente:** inspect available/reserved/damaged balances and pending orders.
- **Chave já utilizada:** generate a new idempotency key only for a genuinely different operation; replay the same payload with the original key.
- **Comando inválido:** positive quantity, required reason for adjustment and valid source/destination are mandatory.
- Kits move through components; do not adjust the kit SKU directly.

## Order/payment mismatch

- Order snapshots cannot change items, prices, currency or canonical totals after creation.
- A capture must cover the order total before stock is captured.
- Mercado Pago must be explicitly linked to the marketplace account; ambiguous/missing references are rejected.
- A refund does not restore stock. Register and accept the physical return.
- Out-of-order events are retained for review and must not be “fixed” by editing rows directly.

## Marketplace connection fails

- Confirm callback URL and scopes exactly match the provider application.
- Check server secret names and expiry without printing values.
- Confirm account ownership/capabilities. The worker rejects cross-account resources and disabled writes.
- For 401/403, reconnect/refresh; for 429, keep the job queued and honor provider retry delay.
- Shopee returning unavailable is expected until partner approval and verified official contract configuration; do not bypass `assertVerified`.

## Synchronization is not moving

1. Check `sync_scheduler_status()` as an administrator/service operation; it reveals state, not keys.
2. Inspect queue status, attempts, sanitized error and next retry in **Sincronização**.
3. Confirm Cron, Vault and `pg_net` are available in the hosted project.
4. Rerun the backend workflow to install/rotate the scheduler idempotently. Failed deployment/health preserves or rolls back to the previous key.
5. Retry ordinary jobs from the UI. Resolve conflicts only after comparing central and provider values; the decision is audited.

## Reports look wrong

- Confirm organization IANA time zone, inclusive start/exclusive end dates and explicit currency.
- Sales are recognized once when captured payments reach the full order total; refunds remain in their event period.
- Inventory valuation is base-cost value, not converted into the selected sales currency.
- Accepted returns reduce net quantities/cost. Pending/rejected returns do not.

## Update does not appear/install

- Confirm stable/beta selection and current/minimum SemVer.
- Optional deferral lasts 24 hours; mandatory updates cannot be deferred.
- Verify active release platform/architecture, Storage object and `.sig` pairing.
- Invalid signatures and incompatible artifacts must fail. Never disable verification.
- If the app remains blocked, install the same signed compatible installer over the existing version; preserve the diagnostic and do not uninstall first.

## Verification environment failures

- `initdb: command not found`: install PostgreSQL 17 and put its `bin` directory on `PATH`.
- pgTAP missing: install the PostgreSQL 17 pgTAP package and `prove`.
- Linux Rust fails on `glib-2.0`/WebKit: install native GTK/WebKit development libraries or use the authoritative Windows CI job.
- `No space left on device`: remove disposable build caches/artifacts, not tracked source or user data, then rerun from a clean install.
- Bundle warning above 500 kB is informational unless the configured build gate changes.

Never “repair” production by direct table edits. Preserve evidence and follow [backup/recovery](backup-recovery.md).
