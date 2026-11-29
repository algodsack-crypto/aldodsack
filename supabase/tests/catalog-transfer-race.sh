#!/usr/bin/env bash
# inventory-race.sh has seeded one SKU and sold its last unit.
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
session() {
  psql -XqAt -v ON_ERROR_STOP=1 -c "begin; set local role authenticated;
    select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
    $1; commit;"
}
session "select stock_receipt(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,1,500,'purchase','race-receipt','Compra')"
transfer="select stock_transfer(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,md5('destino')::uuid,1,"
# Wait until the second backend actually blocks on the first transfer before committing.
PGAPPNAME=transfer-a session "${transfer}'race-a','Envio');
do \$wait\$ declare deadline timestamptz := clock_timestamp()+interval '10 seconds'; begin loop
 perform pg_stat_clear_snapshot();
 exit when exists(select from pg_stat_activity where application_name='transfer-b' and pg_backend_pid()=any(pg_blocking_pids(pid)));
 if clock_timestamp()>deadline then raise exception 'Competing transfer never blocked'; end if;
 perform pg_sleep(0.02); end loop; end \$wait\$" >"$tmp/a" &
first=$!
until [[ $(psql -XAtc "select count(*) from pg_stat_activity where application_name='transfer-a' and state='active'") = 1 ]]; do
  kill -0 "$first" || exit 1
  sleep .02
done
if PGAPPNAME=transfer-b session "${transfer}'race-b','Envio')" >"$tmp/b" 2>&1; then exit 1; fi
wait "$first"
grep -F 'Saldo insuficiente' "$tmp/b"
test "$(psql -XAtc "select available from stock_balances where warehouse_id=md5('destino')::uuid")" = 1
test "$(psql -XAtc "select count(*) from inventory_outbox o join stock_movements m on m.id=o.movement_id where m.operation='transfer'")" = 1
echo 'PASS: competing transfers committed one destination credit and one event'
