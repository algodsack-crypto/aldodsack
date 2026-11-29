#!/usr/bin/env bash
# Run on an empty disposable database with Supabase roles and auth.uid().
set -euo pipefail
cd "$(dirname "$0")/../.."
psql_test=(psql -X -q -v ON_ERROR_STOP=1)
for migration in supabase/migrations/*.sql; do
  "${psql_test[@]}" -1 -f "$migration"
  if [[ ${migration##*/} == 20261128234000_orders.sql ]]; then
    "${psql_test[@]}" -f supabase/tests/fixtures/inventory.psql
    "${psql_test[@]}" <<'SQL'
set role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,false);
select * from apply_inventory_command(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,
 'adjust_in',5,'seed',auth.uid(),'Contagem');
select apply_order_event(md5('inv-org')::uuid,'ML','legacy','1','paid',jsonb_build_array(jsonb_build_object(
 'variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,'quantity','2')));
SQL
  fi
done

"${psql_test[@]}" <<'SQL'
set role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,false);
do $$
declare
  original uuid;
  replay uuid;
  payload jsonb := jsonb_build_array(jsonb_build_object('variation_id',md5('inv-var')::uuid,
    'warehouse_id',md5('origem')::uuid,'quantity','2'));
begin
  select id into strict original from orders where external_order_id='legacy';
  replay := apply_order_event(md5('inv-org')::uuid,'ML','legacy','1','paid',payload);
  if replay is distinct from original then raise exception 'Retry returned different order'; end if;
  begin
    perform apply_order_event(md5('inv-org')::uuid,'ML','legacy','1','paid',
      jsonb_set(payload,'{0,quantity}','2'));
    raise exception 'Accepted changed payload';
  exception when invalid_parameter_value then null; end;
  if (select count(*) from order_events)<>1 or (select count(*) from stock_movements)<>2
    or (select available from stock_balances) is distinct from 3 then
    raise exception 'Retry affected stock or event history';
  end if;
end $$;
reset role;
update organization_members set role='viewer';
set role authenticated;
do $$
declare prior order_events;
begin
  select * into strict prior from order_events;
  perform apply_order_event(prior.organization_id,'ML','legacy',prior.event_id,'paid',prior.items);
  raise exception 'Viewer replayed an event';
exception when insufficient_privilege then null; end $$;
SQL
echo 'PASS: authorized legacy retry returned original order with one sale'
