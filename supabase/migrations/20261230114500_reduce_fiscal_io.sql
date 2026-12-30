-- Fail quickly rather than queue writers behind a blocked index build.
set local lock_timeout = '1s';
set local statement_timeout = '15s';

-- Match fiscal_sales exactly, including the preference for ERP snapshots on timestamp ties.
create index fiscal_sales_latest on ml_private.snapshots
  (org,account,id,updated desc,(kind='order') desc)
  where kind in ('order','fiscal_order');

-- Lookup by the existing dispatch UUID, for sales not yet integrated into the ERP.
create index fiscal_sales_by_snapshot_id on ml_private.snapshots
  (org,ml_private.fiscal_snapshot_id(org,account,id))
  where kind in ('order','fiscal_order');

-- Stock outbox entries are produced from the movement's UUID. Refuse a deployment
-- on incompatible historical data instead of changing any records.
create index inventory_outbox_org_variation_version on public.inventory_outbox
  (organization_id,((payload->>'variation_id')::uuid),version desc);
