# Architecture

## System boundary

The application is an organization-scoped modular monolith:

1. A Tauri 2 Windows process hosts the React/TypeScript interface.
2. Supabase Auth issues the user session. The client receives only the project URL and publishable key.
3. Postgres transactions are authoritative for catalog, inventory, orders, money, mappings and synchronization state.
4. Row Level Security and server-side permission checks isolate organizations and business roles.
5. Edge Functions hold privileged provider logic, validate callbacks/webhooks and execute background work.
6. GitHub Actions verifies the repository, deploys the backend and produces signed NSIS updater artifacts.

The desktop is not a trusted backend. Hiding a button is convenience; every critical write is re-authorized by an RPC or Edge Function.

## Domain modules

- **Identity/RBAC:** profiles, organizations, memberships, invitations, four business roles and immutable audit entries.
- **Catalog/inventory:** products, variations, EAN, images, suppliers, warehouses/bins, kits, stock ledger, reservations and outbox.
- **Orders/financials:** customers, immutable order snapshots, payments, shipments, returns, refunds and event timelines.
- **Commercial:** mapping suggestions/conflicts/history, channel prices, guarded previews and listing commands.
- **Reporting:** currency-aware sales/profit reports, inventory valuation, notifications and exports.
- **Integrations:** account capability discovery, OAuth state, private token references, webhook inbox, leases, retries and reconciliation.
- **Desktop update:** signed release registry, stable/beta channels, minimum version and mandatory policy.

## Inventory consistency

`apply_inventory_command` and the hardened order functions are the only supported mutation boundary. They lock the organization/SKU scope, enforce non-negative availability, verify idempotency keys and write movements. A confirmed movement creates a versioned `inventory_outbox` row in the same transaction. Kits expand to their components; direct movement of a kit SKU is rejected.

Availability is `sellable_physical - reserved`; damaged, incoming and in-transit quantities are separate. Refunds never restore stock. Only an inspected, accepted physical return can create a restore movement.

## Integration data flow

```text
provider webhook/poll -> validated inbox -> normalized event -> transactional domain RPC
stock movement -> inventory outbox -> fan-out jobs -> provider write -> read-after-write
                                                -> retry/dead letter/conflict
scheduled reconciliation -> provider snapshot -> confirm or audited conflict resolution
```

Workers claim rows with bounded leases. Retryable errors use capped backoff and provider retry hints. A stale write triggers a compensating job so a late provider response cannot become authoritative. Central inventory wins by default; a provably newer or ambiguous external value becomes a visible conflict.

Scheduler key rotation accepts the current and previous keys during a grace period. Vault and cron change in one transaction, health is checked, then the previous key is revoked; failed health checks roll back.

## Provider boundaries

Mercado Livre and Mercado Pago have concrete adapters and fail closed when ownership/capabilities do not match. Mercado Pago remains a separate connection explicitly linked to a marketplace account/order scope.

Shopee is different: the source contains only a contract verification boundary and disabled stock/price adapter. It does not guess host, signing algorithm, scopes or endpoint paths. Until an approved partner account and current official contract are reviewed, OAuth/push return an unavailable state and the UI says approval is pending. See [marketplace integrations](integrations/marketplaces.md).

## Release/update flow

The production workflow builds an NSIS updater bundle, signs it through Tauri, stores the private artifact in Supabase Storage and atomically promotes a release row. `windows-updates` returns a Tauri-compatible signed feed only for compatible platform, architecture and stable/beta channel. Mandatory releases below `minimum_version` block normal content; optional releases can be deferred for 24 hours. Installation is in-place and does not require uninstalling the prior version.

## Environments and failure boundaries

Development uses the idempotent fictional seed. Staging has a separate Supabase project, provider test applications and signing material. Production uses protected GitHub environments and the dedicated E-commerce Supabase project. No secret, token, database or OAuth application is shared between environments.

External calls can fail without corrupting the central ledger: provider effects remain pending/retryable until confirmed. Database rollback is not automated; schema migrations are forward-compatible and client recovery uses a compatible signed version. See [development](development.md), [backup/recovery](backup-recovery.md) and [database/RLS](database-and-rls.md).
