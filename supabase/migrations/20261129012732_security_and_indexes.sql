do $$
begin
  if to_regprocedure('public.rls_auto_enable()') is not null then
    revoke all on function public.rls_auto_enable() from public, anon, authenticated;
  end if;
end $$;

create index if not exists ml_accounts_actor_idx on ml_private.accounts(actor);
create index if not exists ml_accounts_warehouse_idx on ml_private.accounts(org,warehouse) where warehouse is not null;
create index if not exists ml_locations_warehouse_idx on ml_private.locations(org,warehouse);
create index if not exists ml_transactions_actor_idx on ml_private.transactions(actor);
create index if not exists integration_audit_job_idx on public.integration_audit(job_id);
create index if not exists integration_oauth_account_idx on public.integration_oauth(organization_id,channel,account_id);
create index if not exists inventory_adjustments_movement_idx on public.inventory_adjustments(organization_id,movement_id);
create index if not exists order_events_order_idx on public.order_events(organization_id,order_id);
create index if not exists order_items_order_idx on public.order_items(organization_id,order_id);
create index if not exists order_items_variation_idx on public.order_items(organization_id,variation_id);
create index if not exists order_items_warehouse_idx on public.order_items(organization_id,warehouse_id);
