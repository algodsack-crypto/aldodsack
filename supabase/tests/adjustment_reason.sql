\set ON_ERROR_STOP on
begin;
\ir fixtures/inventory.psql
update organization_members set business_role='manager';
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
do $$
declare
  org uuid := md5('inv-org')::uuid;
  sku uuid := md5('inv-var')::uuid;
  warehouse uuid := md5('origem')::uuid;
begin
  begin
    perform apply_inventory_command(org,sku,warehouse,'adjust_in',1,'tabs',auth.uid(),E'\t\t');
    raise exception 'Direct RPC accepted a tab-only adjustment reason';
  exception when check_violation or invalid_parameter_value then null;
  end;
  if exists (select from stock_balances) or exists (select from stock_movements) then
    raise exception 'Rejected adjustment changed stock';
  end if;
  perform apply_inventory_command(org,sku,warehouse,'adjust_in',2,'ok',auth.uid(),E'\tContagem\t');
  if not exists (select from inventory_adjustments where reason=E'\tContagem\t')
    or not exists (select from stock_balances where available=2) then
    raise exception 'Valid adjustment was not applied';
  end if;
end $$;
rollback;
