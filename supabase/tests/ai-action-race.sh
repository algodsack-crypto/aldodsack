#!/usr/bin/env bash
set -euo pipefail
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
sql=(psql -XqAt -v ON_ERROR_STOP=1)
actor="md5('ai-race-actor')::uuid"
org="md5('ai-race-org')::uuid"
as_actor="set local role authenticated; select set_config('request.jwt.claim.sub',($actor)::text,true);"
"${sql[@]}" -c "insert into auth.users(id) values($actor);
  insert into organizations values($org,'AI race');
  insert into organization_members(organization_id,user_id,role) values($org,$actor,'member');
  $as_actor insert into ai_conversations(organization_id,title) values($org,'Race');" >/dev/null
chat=$("${sql[@]}" -c "select id from ai_conversations where organization_id=$org")
propose() {
  "${sql[@]}" -c "set role service_role; select ai_propose_action($org,'$chat',$actor,
    'model','catalog.update_product','catalog.write','{}','{}',repeat('a',64),gen_random_uuid(),
    now()+interval '1 hour',false)"
}
confirm() {
  echo "$as_actor select ai_confirm_action(id,proposal_hash,false) from ai_action_proposals where id='$1'"
}
race() {
  local command="$1" expected="$2"
  # Signal readiness only after A owns the proposal lock. Commit only after B is queued.
  PGAPPNAME=ai_race_a "${sql[@]}" >"$tmp/a" <<SQL &
begin;
$command;
\! touch '$tmp/ready'
do \$wait\$ declare deadline timestamptz:=clock_timestamp()+interval '10 seconds'; begin loop
  perform pg_stat_clear_snapshot();
  exit when exists(select from pg_stat_activity where application_name='ai_race_b'
    and pg_backend_pid()=any(pg_blocking_pids(pid)));
  if clock_timestamp()>deadline then raise exception 'No competing backend observed'; end if;
  perform pg_sleep(.02);
end loop; end \$wait\$;
commit;
SQL
  local first=$!
  until [[ -f "$tmp/ready" ]]; do kill -0 "$first" || return 1; sleep .02; done
  if PGAPPNAME=ai_race_b "${sql[@]}" -c "begin; $command; commit" >"$tmp/b" 2>&1; then return 1; fi
  wait "$first"
  grep -Fq "$expected" "$tmp/b"
  rm "$tmp/ready"
}
proposal=$(propose)
race "$(confirm "$proposal")" 'Proposal is not pending'
claim="set local role service_role; select ai_claim_action('$proposal',repeat('a',64))"
race "$claim" 'No available confirmation'
test "$("${sql[@]}" -c "select count(*) from ai_action_executions where proposal_id='$proposal'")" = 1
test "$("${sql[@]}" -c "select string_agg(action,',' order by id) from organization_audit_log
  where details->>'proposal_id'='$proposal'")" = ai.proposed,ai.confirmed,ai.running
echo 'PASS: competing AI confirmations and dispatches produce one execution'

proposal=$(propose)
"${sql[@]}" -c "begin; $(confirm "$proposal"); commit" >/dev/null
"${sql[@]}" -c "delete from organization_members where organization_id=$org and user_id=$actor"
test "$("${sql[@]}" -c "set role service_role; select ai_claim_action('$proposal',repeat('a',64))")" = denied
test "$("${sql[@]}" -c "select status from ai_action_proposals where id='$proposal'")" = denied
test "$("${sql[@]}" -c "select count(*) from organization_audit_log where details->>'proposal_id'='$proposal'
  and action='ai.denied' and details->>'error_code'='permission_revoked'")" = 1
test "$("${sql[@]}" -c "select count(*) from ai_action_executions where proposal_id='$proposal'")" = 0
echo 'PASS: revoked dispatch commits its terminal state and audit across sessions'

# A dependency can disappear after confirmation but before the executor obtains
# its row lock. The waiting executor must commit stale plus audit, never roll back
# into confirmed or create a dispatch receipt.
delete_actor="md5('ai-delete-actor')::uuid"
delete_org="md5('ai-delete-org')::uuid"
delete_product="md5('ai-delete-product')::uuid"
delete_variation="md5('ai-delete-variation')::uuid"
delete_warehouse="md5('ai-delete-warehouse')::uuid"
"${sql[@]}" -c "insert into auth.users(id) values($delete_actor);
  insert into organizations values($delete_org,'AI delete race');
  insert into organization_members(organization_id,user_id,role,business_role) values($delete_org,$delete_actor,'member','manager');
  insert into products(id,organization_id,name) values($delete_product,$delete_org,'Produto');
  insert into variations(id,organization_id,product_id,sku) values($delete_variation,$delete_org,$delete_product,'DELETE-RACE');
  insert into warehouses(id,organization_id,name) values($delete_warehouse,$delete_org,'Removível');
  insert into stock_balances(organization_id,variation_id,warehouse_id,sellable_physical) values($delete_org,$delete_variation,$delete_warehouse,5);
  set local role authenticated; select set_config('request.jwt.claim.sub',($delete_actor)::text,true);
  insert into ai_conversations(organization_id,title,source_permissions) values($delete_org,'Delete race','{}');" >/dev/null
delete_chat=$("${sql[@]}" -c "select id from ai_conversations where organization_id=$delete_org")
delete_proposal=$("${sql[@]}" -c "set role service_role; select ai_prepare_operational_action($delete_org,'$delete_chat',$delete_actor,
  'model','propose_inventory_command',jsonb_build_object('operation','adjust_in','variation_id',$delete_variation,
  'warehouse_id',$delete_warehouse,'quantity',1,'reason','Race','destination_warehouse_id',null,
  'reservation_id',null,'unit_cost_minor',null,'receipt_source',null),gen_random_uuid())")
delete_hash=$("${sql[@]}" -c "select proposal_hash from ai_action_proposals where id='$delete_proposal'")
"${sql[@]}" >"$tmp/delete-a" <<SQL &
begin;
delete from stock_balances where organization_id=$delete_org and variation_id=$delete_variation and warehouse_id=$delete_warehouse;
\! touch '$tmp/delete-ready'
do \$wait\$ declare deadline timestamptz:=clock_timestamp()+interval '10 seconds'; begin loop
  perform pg_stat_clear_snapshot();
  exit when exists(select from pg_stat_activity where application_name='ai_delete_b'
    and pg_backend_pid()=any(pg_blocking_pids(pid)));
  if clock_timestamp()>deadline then raise exception 'No competing delete executor observed'; end if;
  perform pg_sleep(.02);
end loop; end \$wait\$;
commit;
SQL
delete_first=$!
until [[ -f "$tmp/delete-ready" ]]; do kill -0 "$delete_first" || exit 1; sleep .02; done
PGAPPNAME=ai_delete_b "${sql[@]}" -c "set local role authenticated;
  select set_config('request.jwt.claim.sub',($delete_actor)::text,true);
  select ai_execute_operational_action('$delete_proposal','$delete_hash',false)->>'status';" >"$tmp/delete-b"
wait "$delete_first"
grep -Fxq stale "$tmp/delete-b"
test "$("${sql[@]}" -c "select status from ai_action_proposals where id='$delete_proposal'")" = stale
test "$("${sql[@]}" -c "select count(*) from ai_action_executions where proposal_id='$delete_proposal'")" = 0
test "$("${sql[@]}" -c "select count(*) from organization_audit_log where details->>'proposal_id'='$delete_proposal' and action='ai.stale'")" = 1
echo 'PASS: concurrent dependency deletion commits stale without dispatch'
