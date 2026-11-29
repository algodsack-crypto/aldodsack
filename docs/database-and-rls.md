# Database and Row Level Security

## Data model

The schema is organization-scoped. Important groups are:

- `organizations`, `profiles`, `organization_members`, `role_permissions`, invitations and audit log.
- `products`, `variations`, images, brands, categories, suppliers, kits, warehouses, bins and SKU locations.
- `stock_balances`, `stock_movements`, reservations, adjustments and transactional inventory outbox.
- `marketplace_accounts`, listings/variations/mappings, mapping suggestions/conflicts/history and guarded price/listing previews.
- `customers`, orders/items/events, payments, shipments, returns/refunds and normalized ingestion events.
- webhook inbox, sync jobs/attempts/conflicts, notifications and desktop releases.
- Private `ml_private`, `mp_private`, `inventory_private`, `order_private`, `mapping_private`, `pricing_private`, `reporting_private` and `sync_private` schemas.

Money is stored in integer minor units plus ISO currency. Quantities are constrained integers. Foreign keys include the organization identifier wherever a cross-tenant mismatch must be impossible.

## RLS model

Every exposed business table has RLS enabled. API grants are explicit after default grants are revoked. Read policies require a membership in the row's organization; sensitive writes use validated RPCs or Edge Functions rather than direct table mutation.

The four business roles are:

- `administrator`: all organization actions.
- `manager`: operational and commercial management, limited user administration, no owner/secret/release authority.
- `operator`: ordinary catalog, inventory, order and mapping work; no bulk price/listing operations or integration administration.
- `viewer`: read-only operational/report access.

`has_permission(module, action, org_id)` resolves the server-side matrix. It does not trust editable user metadata. UI route guards mirror the matrix but are not the authorization boundary.

## Privileged functions

`SECURITY DEFINER` is used only for narrow transactional APIs. Each function fixes `search_path`, validates `auth.uid()`/role or is restricted to `service_role`, and revokes default `PUBLIC` execution. Representative boundaries:

- `apply_inventory_command`, `stock_receipt`, warehouse/bin/catalog RPCs.
- hardened order, payment and return event functions.
- mapping, price preview/apply and listing command APIs.
- synchronization claim/finish/conflict and scheduler administration functions.
- report and notification functions.
- release promotion restricted to `service_role`.

Private provider token tables are not exposed to `anon` or `authenticated`. The browser sees capability/connection state, never ciphertext or refresh tokens.

## Consistency and concurrency

Inventory mutations lock the organization/SKU scope and use unique idempotency keys. Orders preserve immutable item and financial snapshots. Mapping uniqueness prevents one external variation from silently pointing at two internal SKUs. Jobs use `FOR UPDATE SKIP LOCKED`, leases and generation checks. Races for stock, transfers, kits and integrations have dedicated shell tests under `supabase/tests/`.

## Seed

`supabase/seed.sql` creates one fictional organization, four users/roles, two warehouses with bins, variations and a kit, balances, ML/Shopee mappings for the same SKU, channel prices, an order/payment/shipment, notifications and successful/dead-letter sync examples. Marketplace accounts remain disconnected and no token rows are created.

Apply locally with:

```bash
npx supabase db reset --no-seed
PGOPTIONS='-c aldodsack.demo_seed=enabled' \
  psql "$LOCAL_DATABASE_URL" -X -v ON_ERROR_STOP=1 -f supabase/seed.sql
```

Automatic seed execution is disabled. Without the explicit session marker the file aborts before inserting; a fixed UUID collision, missing demo marker or incompatible organization/user/profile/role metadata aborts and rolls back the complete transaction. Never apply the demonstration seed to production.

## Retention

- Ordinary integration jobs/payload references: 90 days.
- Dead-letter jobs and sync conflicts: 365 days.
- Security/organization audit: operational policy is 365 days; export before deletion when legally required. Automatic pruning for these audit tables is not currently versioned.
- Desktop release records: indefinite.

`prune_sync_history` removes eligible sync/outbox data in bounded batches. Retention is not a backup; follow [backup/recovery](backup-recovery.md).

## Verification

`npm run test:db` creates a disposable PostgreSQL 17 cluster, applies every migration, executes pgTAP, RLS and procedural suites, runs a UI/database scenario, exercises concurrent races and upgrades a legacy order database. `supabase/tests/tenant_rls.sql` and module-specific suites prove cross-organization isolation and permission boundaries.
