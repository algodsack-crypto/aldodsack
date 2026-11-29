#!/usr/bin/env bash
set -euo pipefail

psql -Xq -v ON_ERROR_STOP=1 <<'SQL'
insert into auth.users(id) values(md5('kit-race-manager')::uuid);
insert into organization_members(organization_id,user_id,role,business_role)
  values(md5('inv-org')::uuid,md5('kit-race-manager')::uuid,'owner','manager');
insert into variations(id,organization_id,product_id,sku) values
  (md5('race-leaf')::uuid,md5('inv-org')::uuid,md5('inv-prod')::uuid,'RACE-LEAF'),
  (md5('race-kit')::uuid,md5('inv-org')::uuid,md5('inv-prod')::uuid,'RACE-KIT');
insert into kit_components values(md5('inv-org')::uuid,md5('race-kit')::uuid,md5('race-leaf')::uuid,2);
set role authenticated;
select set_config('request.jwt.claim.sub',md5('kit-race-manager')::uuid::text,false);
select stock_receipt(md5('inv-org')::uuid,md5('race-leaf')::uuid,md5('origem')::uuid,
  2,100,'purchase','kit-race-stock','Compra');
SQL

task3_race_tmp=$(mktemp -d)
trap 'rm -rf "$task3_race_tmp"' EXIT

order_session() {
  local order_id=$1
  local suffix=$2
  psql -XqAt -v ON_ERROR_STOP=1 <<SQL
begin;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('kit-race-manager')::uuid::text,true);
select apply_order_event(md5('inv-org')::uuid,'ML','$order_id','1','pending',
  jsonb_build_array(jsonb_build_object('variation_id',md5('race-kit')::uuid,
    'warehouse_id',md5('origem')::uuid,'quantity',1)));
$suffix
commit;
SQL
}

PGAPPNAME=kit-order-a order_session kit-race-a "
do \$wait\$ declare deadline timestamptz:=clock_timestamp()+interval '10 seconds'; begin loop
  perform pg_stat_clear_snapshot();
  exit when exists(select from pg_stat_activity where application_name='kit-order-b'
    and pg_backend_pid()=any(pg_blocking_pids(pid)));
  if clock_timestamp()>deadline then raise exception 'Competing kit order never blocked'; end if;
  perform pg_sleep(0.02); end loop; end \$wait\$;" >"$task3_race_tmp/a" &
task3_first=$!

until [[ $(psql -XAtc "select count(*) from pg_stat_activity where application_name='kit-order-a' and state='active'") = 1 ]]; do
  kill -0 "$task3_first" || exit 1
  sleep .02
done

if PGAPPNAME=kit-order-b order_session kit-race-b '' >"$task3_race_tmp/b" 2>&1; then
  exit 1
fi
wait "$task3_first"
grep -F 'Saldo insuficiente' "$task3_race_tmp/b"
test "$(psql -XAtc "select reserved from stock_balances where variation_id=md5('race-leaf')::uuid")" = 2
test "$(psql -XAtc "select count(*) from orders where external_order_id like 'kit-race-%'")" = 1
test "$(psql -XAtc "select count(*) from order_inventory_allocations where variation_id=md5('race-leaf')::uuid")" = 1
test "$(psql -XAtc "select count(*) from stock_movements where operation='reserve' and variation_id=md5('race-leaf')::uuid")" = 1
echo 'PASS: concurrent kit orders reserve consolidated leaves once'
