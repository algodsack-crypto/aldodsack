-- Manual rollback only. Restore the previous mercado-livre-invoices function first.
begin;
set local lock_timeout = '1s';
drop index if exists public.inventory_outbox_org_variation_version;
drop index if exists ml_private.fiscal_sales_by_snapshot_id;
drop index if exists ml_private.fiscal_sales_latest;
commit;
