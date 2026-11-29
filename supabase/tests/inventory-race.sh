#!/usr/bin/env bash
# Run against an empty disposable migrated database.
set -eu
cd "$(dirname "$0")"
psql -Xq -v ON_ERROR_STOP=1 -f fixtures/inventory.psql
psql -Xq -v ON_ERROR_STOP=1 -c "update organization_members set business_role='manager'"
cmd() {
  psql -XqAt -v ON_ERROR_STOP=1 <<SQL
begin;
set local role authenticated;
set local request.jwt.claim.sub = '$(printf inv-user | md5sum | cut -d' ' -f1)';
select new_available from apply_inventory_command(md5('inv-org')::uuid,md5('inv-var')::uuid,
 md5('origem')::uuid,'$1',1,'$2',auth.uid(),'Contagem');
$3
commit;
SQL
}
cmd adjust_in initial ''
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
cmd sale sale-a "\\! touch '$tmp/locked'
do \$wait\$
declare deadline timestamptz := clock_timestamp() + interval '10 seconds';
begin
  loop
    perform pg_stat_clear_snapshot();
    exit when exists (
      select from pg_stat_activity b where b.application_name = 'inventory-sale-b'
      and pg_backend_pid() = any(pg_blocking_pids(b.pid))
    );
    if clock_timestamp() >= deadline then raise exception 'Second seller never blocked'; end if;
    perform pg_sleep(0.02);
  end loop;
end \$wait\$;" >"$tmp/a" &
seller=$!
while [[ ! -f "$tmp/locked" ]]; do kill -0 "$seller" || exit 1; sleep .02; done
if PGAPPNAME=inventory-sale-b cmd sale sale-b '' >"$tmp/b" 2>&1; then exit 1; fi
wait "$seller"
grep -F 'Saldo insuficiente' "$tmp/b"
test "$(psql -XAtc 'select available from stock_balances')" = 0
test "$(psql -XAtc "select count(*) from stock_movements where operation='sale'")" = 1
echo 'PASS: one committed sale, zero available'
