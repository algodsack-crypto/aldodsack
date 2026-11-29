#!/usr/bin/env bash
# Run only in the disposable database created by tests/foundation/database.sh.
set -euo pipefail
sql=(psql -XqAt -v ON_ERROR_STOP=1)
"${sql[@]}" <<'SQL'
insert into organizations values (md5('race')::uuid,'Loja');
insert into marketplace_accounts (organization_id,channel,id,name)
values (md5('race')::uuid,'ML',md5('race')::uuid,'Conta');
select record_integration_event(md5('race')::uuid,'ML',md5('race')::uuid,'race');
SQL
coproc HOLDER { "${sql[@]}"; }
holder_pid=$HOLDER_PID
echo "begin; set role service_role; select count(*) from claim_sync_jobs('first',1);" >&"${HOLDER[1]}"
read -rt 5 claimed <&"${HOLDER[0]}"
test "$claimed" = 1
second=$(PGOPTIONS='-c statement_timeout=3000' "${sql[@]}" -c "set role service_role; select count(*) from claim_sync_jobs('second',1)")
test "$second" = 0
printf 'commit;\n\\q\n' >&"${HOLDER[1]}"
wait "$holder_pid"
echo 'PASS concurrent claim: one owner'
