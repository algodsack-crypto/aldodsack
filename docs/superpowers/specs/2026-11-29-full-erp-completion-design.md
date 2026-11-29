# Full E-commerce ERP Completion Design

**Date:** 2026-11-29  
**Status:** Approved by delegated product authority  
**Source of truth:** the original 20-section product request supplied by the owner

## Objective

Turn the current operational MVP into the complete Portuguese-language Windows desktop ERP requested by the owner, with inventory as the source of truth and Mercado Livre, Shopee and Mercado Pago as capability-gated integrations. “Complete” means every implementable requirement is represented in the schema, service layer, user interface, tests and documentation. Live marketplace activation remains a separate acceptance gate because it requires official accounts, approvals and secrets that cannot be fabricated.

## Current State

The existing application has a strong transactional inventory ledger, organization isolation, basic orders, manual listing mappings, a partial Mercado Livre adapter and a signed-updater architecture. Independent audits found that the broader ERP remains partial: rich catalog, RBAC, financial orders, pricing, reports, autonomous reconciliation, Mercado Pago, real Shopee, professional administration UX and several updater/release controls are incomplete or absent.

## Delivery Approach

Three approaches were considered:

1. **Single giant rewrite.** It would maximize apparent breadth but creates unacceptable migration, regression and review risk.
2. **Vertical completion packages (selected).** Extend the existing modular monolith in dependency order, keeping each package testable and releasable. This preserves the proven inventory core and supports independent review.
3. **External integrations first.** This is blocked by marketplace approvals and would leave the ERP model too thin for reliable order, payment and reporting data.

The selected approach is a sequence of vertical packages with a schema-first contract, test-driven implementation and continuous integration after each package.

## Architecture

- **Desktop:** Tauri 2 + React + TypeScript, distributed as an in-place Windows installer.
- **Backend:** Supabase Postgres, Auth, RLS, Storage, Realtime, Cron and Edge Functions.
- **Domain model:** organization-scoped modular monolith. Postgres transactions are authoritative for inventory, orders and financial records.
- **Integration model:** inbox/outbox, idempotent jobs, leases, exponential retry, dead-letter handling, reconciliation and conflict records.
- **Marketplace adapters:** a common contract for OAuth, catalog, orders, stock, prices, listings, payments, shipping, returns and capability discovery. Unsupported or unapproved capabilities remain explicitly disabled in the UI.
- **Security:** least-privilege RLS, server-only secrets, encrypted provider tokens, role/action checks, immutable audit records, payload validation and rate limiting.
- **Updates:** GitHub Actions builds and signs installers; Supabase publishes a signed update manifest; the app supports stable/beta channels, mandatory minimum versions, progress, deferral for optional updates and recovery guidance.

## Completion Packages

### 1. Identity, organization and professional shell

- Password recovery, profile and company settings.
- Four business roles: Administrator, Manager, Operator and Viewer.
- Permission matrix by module/action, member invitations and access audit.
- Persistent sidebar, route-based navigation, dark mode, keyboard/focus support, toasts, dialogs, confirmation flows, pagination and error details.

### 2. Rich catalog, inventory and procurement

- Product, variation, barcode/EAN, brand, category, supplier, cost, dimensions, weight, images, attributes and lifecycle status.
- Warehouses and bin locations; physical, reserved, available, damaged, incoming and in-transit quantities.
- Per-SKU minimum, maximum and reorder points; stock valuation and replenishment suggestions.
- Transfers, adjustments, reservations and full movement history in the UI.
- CSV/XLSX import/export, barcode workflow, bulk edit, duplication, kits and bundles.

### 3. Customer, order, payment, shipping and returns

- Unified marketplace accounts, customers, addresses, order items and commercial totals.
- Discounts, fees, freight, taxes, notes and a complete event timeline.
- Payments, Mercado Pago references, shipments/tracking, cancellations, returns and refunds.
- Existing inventory reservation/capture/release/restore semantics remain authoritative.

### 4. Mappings, pricing and listing management

- Automatic matching by SKU, barcode and normalized listing data, with confidence scores.
- Bulk mapping, mapping history, duplicate detection and conflict resolution.
- Central and channel prices, cost/fee/freight inputs, markup, margin, minimum price, promotions and profit preview.
- Price history and protected bulk changes with preview and explicit confirmation.
- Listing creation/editing for title, description, images, attributes and variations where provider capabilities permit.

### 5. Autonomous synchronization

- Inventory outbox events generated in the same transaction as confirmed stock changes.
- Fan-out to every mapped listing/account, per-provider idempotency and read-after-write verification.
- Scheduled polling and reconciliation, explicit dead-letter queue, manual retry and conflict resolution.
- Operational notifications, connection health, queue status and technical logs visible to authorized users.

### 6. Dashboard, reports and exports

- Revenue, profit, order, stock, top-product, channel and integration-health KPIs.
- Period/channel/product filters and saved report parameters.
- Sales, profitability, inventory valuation, movement, low stock, replenishment, orders, payments, listings and synchronization reports.
- CSV and XLSX exports with consistent locale-safe formatting.

### 7. Marketplace adapters

- **Mercado Livre:** finish disconnect/revoke, shipment/return/refund ingestion, reconciliation and capability-safe listing operations.
- **Mercado Pago:** OAuth/credentials contract, signed webhook, payment/refund persistence and order association.
- **Shopee:** full official v2 adapter contract, signing, OAuth, catalog/orders/stock/prices/shipping/returns and push ingestion, activated only after official approval and credentials.
- All adapters expose capability and connection states so unavailable features never appear to be active.

### 8. Release, environments, security and documentation

- Complete backend deployment workflow for every Edge Function and migration-relevant change.
- Development, staging and production configuration boundaries.
- Mandatory/optional updater behavior, progress, compatibility policy and recovery/rollback documentation.
- Dependency, secret and migration-upgrade checks in CI; component, database, concurrency, integration-contract and desktop E2E tests.
- Developer documentation in English and complete Portuguese operator documentation, including setup, OAuth, webhooks, backup, recovery, troubleshooting and security.

## Data and Consistency Rules

1. Every business row is organization-scoped and protected by RLS.
2. Stock is changed only through transactional database commands; direct balance edits are forbidden.
3. External events and writes are idempotent and preserve raw provider identifiers plus normalized records.
4. Marketplace values are not considered synchronized until confirmed by webhook or read-after-write/reconciliation.
5. Financial amounts use integer minor units plus ISO currency codes; quantities use constrained numeric values.
6. Destructive or high-impact bulk actions require preview, affected-record counts and explicit confirmation.
7. External payloads are size-limited, validated and retained only where operationally justified.

## Frozen Builder Decisions

These decisions remove implementation ambiguity and are binding unless an official provider contract requires a stricter rule.

- **Availability:** `available = physical - reserved - damaged`. Incoming and in-transit stock are informative until an explicit receipt movement converts them to physical stock.
- **Valuation:** moving weighted-average cost per SKU and warehouse. Financial snapshots retain the cost used at the time so later purchases do not rewrite historical profit.
- **Orders and stock:** a valid imported/confirmed order reserves stock; the channel-specific confirmed sale/dispatch event captures it. Cancellation releases an uncaptured reservation. A refund never restores stock by itself; only an inspected, accepted physical return creates a restore movement.
- **Kits:** components are authoritative. Kit availability is the minimum floor of each component's available quantity divided by required quantity. Kits cannot contain themselves directly or transitively.
- **Money:** integer minor units; percentages in basis points. Profit is net item revenue minus discounts, marketplace/payment fees, allocated freight/tax and captured cost. Commercial rounding is half-away-from-zero at the final minor-unit boundary.
- **Matching:** automatically link only an exact, unique normalized SKU or EAN match within the organization. Exact barcode ranks above SKU when both are present. Title/attribute similarity is suggestion-only; ties never auto-link.
- **Conflict authority:** central stock normally wins. A provably newer external event creates a blocked conflict instead of overwriting either side; an authorized user chooses central or external and the decision is audited.
- **Critical writes:** inventory, orders, financials, mappings, prices, listings, users and synchronization state mutate only through validated RPCs or Edge Functions, never direct table writes from the desktop.
- **Mercado Pago:** remains a separate financial adapter and connection, associated to orders by provider identifiers rather than assumed Mercado Livre ownership.
- **Offline behavior:** the desktop may display cached browser state during a transient outage but does not support offline mutation or a local write queue.
- **Optional wording:** scanner, kits, dark mode and update channels are mandatory for the code-complete gate.

## State Machines

- **Order:** `pending -> confirmed -> paid -> shipped -> delivered`; cancellation may occur before delivery; `review_required` captures invalid/out-of-order transitions; returns are a related lifecycle rather than rewinding the order.
- **Payment:** `pending -> authorized -> captured`; terminal branches are `cancelled`, `failed`, `partially_refunded` and `refunded`. Event timestamps and provider sequence/version prevent regression.
- **Shipment:** `pending -> ready -> shipped -> delivered`; exceptional branches are `delayed`, `failed` and `returned`.
- **Return:** `requested -> authorized -> in_transit -> received -> inspected -> accepted | rejected`. Only `accepted` may restore stock.
- **Listing command:** `draft -> previewed -> queued -> processing -> confirmed`; failures become `retryable`, `dead_letter` or `conflict`.
- **Connection:** `unconfigured -> connecting -> active`; recoverable states are `refresh_required` and `degraded`; terminal user action is `disconnected`.
- **Sync job:** `pending -> leased -> processing -> confirmed`; failures return to `pending` with backoff or become `dead_letter`; inconsistent confirmed reads become `conflict`.

## Default Permission Matrix

- **Administrator:** all organization actions, including members, connections, releases and settings.
- **Manager:** all catalog, inventory, mapping, order, price, listing, report and sync actions; may invite/update Operator and Viewer, but cannot manage Administrators, organization ownership, secrets or release settings.
- **Operator:** read operational modules; create/edit catalog, execute non-destructive inventory/order/mapping work and retry ordinary sync jobs. Cannot bulk-change prices/listings, resolve high-impact conflicts, manage users/connections or export financial reports.
- **Viewer:** read dashboards, catalog, stock, orders, listings and reports; no mutation or secret-bearing diagnostics.
- Every action is checked server-side; UI visibility is convenience, not authorization.

## Synchronization Contract

1. A stock/order/price transaction writes a versioned outbox row in the same Postgres transaction.
2. A scheduled worker uses `FOR UPDATE SKIP LOCKED` leases, creates one idempotent job per account/listing capability and records the source version.
3. Providers classify errors as permanent, retryable, authorization or rate-limited. Retryable jobs use capped exponential backoff plus provider retry hints.
4. Successful writes are read back or confirmed by a newer webhook before `confirmed`.
5. A watchdog reclaims expired leases; terminal jobs enter a dead-letter queue with a sanitized operator explanation and manual retry eligibility.
6. Periodic reconciliation compares central versions with provider snapshots and creates conflicts instead of silently selecting ambiguous data.
7. Processing runs in Supabase independently of whether the desktop app is open.

## Adapter Contract

Each account exposes granular capabilities (`catalog.read`, `orders.read`, `stock.read/write`, `price.read/write`, `listing.create/edit`, `shipping.read`, `returns.read`, `payments.read/refund`) plus country and API-contract version. Adapters normalize connection, catalog/listing, order, payment, shipment and return records; use cursor-based pagination; return sanitized typed errors; and support idempotency keys where the provider permits. Capabilities are discovered/configured per account, never inferred globally from the provider name.

## Reporting Rules

- Reports use the organization's configured IANA time zone and inclusive start/exclusive end instants.
- Sales recognize captured item revenue at capture time; cash-flow reports use payment/refund event time; profit uses captured revenue and the immutable cost snapshot.
- Cancelled uncaptured orders contribute no revenue. Refunds reduce net revenue in their event period and remain traceable to the original order period.
- Stock valuation is physical non-damaged quantity times current moving-average cost; damaged value is reported separately.
- Every report supports organization isolation, explicit currency display and CSV/XLSX export with stable columns documented in the operator manual.

## Migration, Retention and Environments

- Migrations use expand/migrate/contract: add compatible structures, backfill in bounded idempotent batches, deploy compatible code, and remove legacy structures only after the minimum supported app version advances.
- Destructive database rollback is not automated; release recovery rolls the client forward or back only to versions compatible with the expanded schema.
- Sanitized integration payloads and ordinary job logs are retained 90 days; dead-letter/conflict records and security audit events 365 days; update/release records indefinitely. Tokens are encrypted and never retained in raw payloads.
- Development uses local/synthetic data, staging uses separate Supabase/GitHub environments and test provider apps, and production uses protected environments plus approvals. No secrets are shared across environments.
- The demonstration seed creates one fictional organization, users for each role, warehouses, products/variations, mappings, orders and sync states, with no credentials or real personal data.

## Package Acceptance

Each completion package must pass its focused unit/component/database tests, cross-tenant RLS tests, migration-from-current-schema test, full existing regression suite and independent spec/quality review before the next package begins. A package is not accepted if its backend exists without the corresponding authorized user flow, or if its UI presents a control with no executable backend contract.

## Acceptance Gates

### Code-complete gate

- All implementable requirements above exist across database, backend, UI and documentation.
- Automated suites pass for TypeScript, React, Edge Functions, Postgres/RLS/concurrency, Rust/Tauri and release workflows.
- Independent review reports no Critical or Important findings.

### Externally activated gate

- Owner supplies secrets through GitHub/Supabase dashboards, never through chat or source control.
- Mercado Livre controlled OAuth/webhook/read-write test passes.
- Mercado Pago controlled payment/refund webhook test passes.
- Shopee account is officially approved and controlled catalog/order/stock tests pass.
- Tauri signing and Supabase release credentials produce an installable signed `.exe`, followed by an in-place upgrade test from the previous version.

The project must not be described as externally activated or “100% live” until both gates pass. Missing third-party approval is reported as an external blocker, not hidden behind a completion percentage.

## Non-goals

- Fabricating marketplace credentials, approvals, transactions or provider behavior.
- Bypassing official marketplace policies or undocumented APIs.
- Replacing the proven inventory ledger without a demonstrated correctness issue.
- Claiming a signed production release before a real installer and upgrade have been verified.
