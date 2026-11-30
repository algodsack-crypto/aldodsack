#!/usr/bin/env bash
# Run on an empty disposable database with Supabase roles and auth.uid().
set -euo pipefail
cd "$(dirname "$0")/../.."
psql_test=(psql -X -q -v ON_ERROR_STOP=1)
if grep -Eq 'drop column physical|update public\.stock_balances set physical' \
  supabase/migrations/20261129231001_catalog_inventory_complete.sql \
  supabase/migrations/20261129231025_catalog_inventory_hardening.sql; then
  echo 'physical upgrade contains a table-wide rewrite' >&2
  exit 1
fi
for migration in supabase/migrations/*.sql; do
  if [[ ${migration##*/} == 20261129231025_catalog_inventory_hardening.sql ]]; then
    "${psql_test[@]}" -c "insert into warehouses(organization_id,name) values(md5('inv-org')::uuid,' origem ')"
    set +e
    collision_output=$("${psql_test[@]}" -1 -f "$migration" 2>&1)
    collision_status=$?
    set -e
    if [[ $collision_status -eq 0 || $collision_output != *'Depósitos duplicados por nome normalizado'* ]]; then
      echo "Expected actionable normalized warehouse collision, got: $collision_output" >&2
      exit 1
    fi
    "${psql_test[@]}" -c "delete from warehouses where organization_id=md5('inv-org')::uuid and name=' origem '"
  fi
  if [[ ${migration##*/} == 20261129231204_reporting_financial_periods.sql ]]; then
    "${psql_test[@]}" <<'SQL'
insert into orders(id,organization_id,channel,external_order_id,status,currency,subtotal_minor,total_minor,inventory_state)
values(md5('legacy-report-order')::uuid,md5('inv-org')::uuid,'ML','LEGACY-REPORT','paid','BRL',1000,1000,'captured');
insert into order_items(organization_id,order_id,variation_id,warehouse_id,quantity,sku_snapshot,title,
  unit_price_minor,total_minor,cost_snapshot_minor,currency)
values(md5('inv-org')::uuid,md5('legacy-report-order')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,
  1,'INV','Legado',1000,1000,100,'BRL');
insert into order_payments(id,organization_id,order_id,provider,external_payment_id,status,amount_minor,refunded_minor,
  currency,external_version,occurred_at)
values(md5('legacy-report-payment')::uuid,md5('inv-org')::uuid,md5('legacy-report-order')::uuid,'test',
  'legacy-report-payment','partially_refunded',1000,100,'BRL',2,'2026-12-01 10:00Z');
insert into order_ingestion_events(organization_id,kind,external_event_id,order_id,external_version,occurred_at,status,payload,accepted)
values(md5('inv-org')::uuid,'payment','legacy-report-capture',md5('legacy-report-order')::uuid,1,
  '2026-11-29 10:00Z','captured','{"external_payment_id":"legacy-report-payment","status":"captured"}',true),
  (md5('inv-org')::uuid,'payment','legacy-report-refund',md5('legacy-report-order')::uuid,2,
  '2026-12-01 10:00Z','partially_refunded','{"external_payment_id":"legacy-report-payment","status":"partially_refunded"}',true);
SQL
  fi
  "${psql_test[@]}" -1 -f "$migration"
  if [[ ${migration##*/} == 20261129012349_orders.sql ]]; then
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

"${psql_test[@]}" -c "do \$\$begin if (select captured_at from order_payments where id=md5('legacy-report-payment')::uuid) is distinct from '2026-11-29 10:00Z'::timestamptz then raise exception 'Reporting migration did not preserve historical capture time'; end if; if (select sales_recognized_at from orders where id=md5('legacy-report-order')::uuid) is distinct from '2026-11-29 10:00Z'::timestamptz then raise exception 'Reporting migration did not backfill full-payment recognition'; end if; end\$\$"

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
