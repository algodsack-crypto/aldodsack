begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

update organization_members set business_role='manager' where user_id=md5('inv-user')::uuid;
update variations set cost_minor=500 where id=md5('inv-var')::uuid;
insert into stock_balances(organization_id,variation_id,warehouse_id,sellable_physical)
values(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,10),
  (md5('inv-org')::uuid,md5('inv-var')::uuid,md5('destino')::uuid,0);
insert into marketplace_accounts(organization_id,channel,id,name,status,listing_write_enabled,capabilities)
values(md5('inv-org')::uuid,'ML',md5('ai-account')::uuid,'Conta IA','connected',true,'["listing.edit","price.write"]');
insert into listings(organization_id,channel,account_id,external_listing_id,title,price,status)
values(md5('inv-org')::uuid,'ML',md5('ai-account')::uuid,'MLB-AI','Título atual',10,'active');
insert into listing_variations(organization_id,channel,account_id,external_listing_id,external_variation_id)
values(md5('inv-org')::uuid,'ML',md5('ai-account')::uuid,'MLB-AI','VAR-AI'),
  (md5('inv-org')::uuid,'ML',md5('ai-account')::uuid,'MLB-AI','VAR-AI-2');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
insert into ai_conversations(organization_id,title,source_permissions)
values(md5('inv-org')::uuid,'Revisão de ações','{}') returning id as chat \gset
reset role;

select plan(31);

set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_inventory_command',jsonb_build_object('operation','transfer','variation_id',md5('inv-var')::uuid,
  'warehouse_id',md5('origem')::uuid,'quantity',2,'reason','Reposição','destination_warehouse_id',md5('destino')::uuid,
  'reservation_id',null,'unit_cost_minor',null,'receipt_source',null),md5('review-inventory')::uuid) as inventory_proposal \gset
reset role;
select is((select preview->'parameters'->>'operation' from ai_action_proposals where id=:'inventory_proposal'),'transfer',
  'inventory preview exposes operation');
select is((select preview->'parameters'->>'destination_warehouse_id' from ai_action_proposals where id=:'inventory_proposal'),
  md5('destino')::uuid::text,'inventory preview exposes destination');
select is((select preview->'parameters'->>'quantity' from ai_action_proposals where id=:'inventory_proposal'),'2',
  'inventory preview exposes quantity');

set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_price_change',jsonb_build_object('changes_json',jsonb_build_array(jsonb_build_object(
    'variation_id',md5('inv-var')::uuid,'price_minor',1500,'minimum_price_minor',1000,'channel','central',
    'account_id','00000000-0000-0000-0000-000000000000','marketplace_fee_bps',1000,'payment_fee_bps',300,
    'target_margin_bps',2000,'discount_bps',100,'freight_minor',50,'tax_minor',25,
    'promotion',jsonb_build_object('name','Natal')) )::text),md5('review-price')::uuid) as price_proposal \gset
reset role;
select is((select preview->'parameters'->'changes'->0->>'cost_minor' from ai_action_proposals where id=:'price_proposal'),'500',
  'pricing preview exposes derived current cost');
select is((select preview->'parameters'->'changes'->0->>'marketplace_fee_bps' from ai_action_proposals where id=:'price_proposal'),'1000',
  'pricing preview exposes fees');
select is((select preview->'parameters'->'changes'->0->'promotion'->>'name' from ai_action_proposals where id=:'price_proposal'),'Natal',
  'pricing preview exposes promotion');
select is((select preview->'pricing_calculation'->>'rounding_rule' from ai_action_proposals where id=:'price_proposal'),
  'postgres_numeric_nearest_cent','pricing preview exposes exact rounding rule');
update variations set cost_minor=700 where id=md5('inv-var')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'price_proposal',(select proposal_hash from ai_action_proposals where id=:'price_proposal'),false)->>'status'),
  'stale','variation cost change invalidates pricing proposal');
reset role;

set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_catalog_save',jsonb_build_object('product_id',md5('inv-prod')::uuid,'variation_id',null,'sku','INV-2','name','Produto atualizado',
    'ean',null,'cost_minor',100,'minimum_stock',0,'reorder_point',0,'maximum_stock',10),md5('review-catalog')::uuid) as catalog_proposal \gset
reset role;
update products set name='Mudança concorrente' where id=md5('inv-prod')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'catalog_proposal',(select proposal_hash from ai_action_proposals where id=:'catalog_proposal'),false)->>'status'),
  'stale','existing product change invalidates catalog proposal without variation id');
reset role;

select ai_private.action_contract(md5('inv-org')::uuid,'propose_inventory_command',jsonb_build_object(
  'operation','adjust_in','variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',1,
  'reason','Expira','destination_warehouse_id',null,'reservation_id',null,'unit_cost_minor',null,'receipt_source',null),false) as expired_contract \gset
set local role service_role;
select ai_propose_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a','inventory.command',
  :'expired_contract'::jsonb->>'permission',:'expired_contract'::jsonb->'parameters',:'expired_contract'::jsonb->'preview',
  :'expired_contract'::jsonb->>'source_hash',md5('review-expired')::uuid,clock_timestamp()+interval '20 milliseconds',false,
  array[:'expired_contract'::jsonb->>'permission'],true) as expired_proposal \gset
reset role;
select pg_sleep(.03);
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'expired_proposal',(select proposal_hash from ai_action_proposals where id=:'expired_proposal'),false)->>'status'),
  'expired','expired confirmation returns terminal state without dispatch');
reset role;
select is((select status from ai_action_proposals where id=:'expired_proposal'),'expired','expired state commits');
select ok(exists(select from organization_audit_log where action='ai.expired' and details->>'proposal_id'=:'expired_proposal'),
  'expired state audit commits');

set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_warehouse_create',jsonb_build_object('name','Removível'),md5('review-delete')::uuid) as delete_proposal \gset
reset role;
-- Change the source after proposal so the locked rebuild must produce stale, not an exception.
insert into warehouses(id,organization_id,name) values(md5('removed-warehouse')::uuid,md5('inv-org')::uuid,'Removível');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'delete_proposal',(select proposal_hash from ai_action_proposals where id=:'delete_proposal'),false)->>'status'),
  'stale','changed or removed source becomes terminal stale');
reset role;

set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_inventory_command',jsonb_build_object('operation','transfer','variation_id',md5('inv-var')::uuid,
  'warehouse_id',md5('origem')::uuid,'quantity',1,'reason','Destino removido','destination_warehouse_id',md5('destino')::uuid,
  'reservation_id',null,'unit_cost_minor',null,'receipt_source',null),md5('review-removed')::uuid) as removed_proposal \gset
reset role;
delete from stock_balances where organization_id=md5('inv-org')::uuid and variation_id=md5('inv-var')::uuid
  and warehouse_id=md5('destino')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'removed_proposal',(select proposal_hash from ai_action_proposals where id=:'removed_proposal'),false)->>'status'),
  'stale','removed dependency becomes terminal stale instead of raising');
reset role;

set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_listing_change',jsonb_build_object('commands_json',jsonb_build_array(jsonb_build_object(
    'channel','ML','account_id',md5('ai-account')::uuid,'external_listing_id','MLB-AI','external_variation_id','VAR-AI',
    'kind','edit','payload',jsonb_build_object('title','Título novo','description','Descrição','images','[]'::jsonb,
      'attributes','{}'::jsonb,'variations','[]'::jsonb,'status','active'),'idempotency_key',''))::text),
    md5('review-listing')::uuid) as listing_proposal \gset
reset role;
select is((select preview->'parameters'->'commands'->0->>'kind' from ai_action_proposals where id=:'listing_proposal'),'edit',
  'listing preview exposes command kind');
select is((select preview->'parameters'->'commands'->0->'payload'->>'title' from ai_action_proposals where id=:'listing_proposal'),'Título novo',
  'listing preview exposes full sanitized payload');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'listing_proposal',(select proposal_hash from ai_action_proposals where id=:'listing_proposal'),false)->>'status'),
  'pending_external','listing enqueue remains pending external');
reset role;
select is((select status from ai_action_proposals where id=:'listing_proposal'),'pending_external','proposal persists pending external state');
select ok((select external_references ? 'listing_command_ids' from ai_action_executions where proposal_id=:'listing_proposal'),
  'execution stores marketplace command correlation');
update listing_commands set status='processing' where id=(select (jsonb_array_elements_text(external_references->'listing_command_ids'))::uuid
  from ai_action_executions where proposal_id=:'listing_proposal' limit 1);
update listing_commands set status='confirmed' where id=(select (jsonb_array_elements_text(external_references->'listing_command_ids'))::uuid
  from ai_action_executions where proposal_id=:'listing_proposal' limit 1);
select is((select status from ai_action_proposals where id=:'listing_proposal'),'succeeded','provider confirmation completes proposal');
select ok((select finished_at is not null and error_code is null from ai_action_executions where proposal_id=:'listing_proposal'),
  'provider confirmation records verified external outcome');

set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_listing_change',jsonb_build_object('commands_json',jsonb_build_array(
    jsonb_build_object('channel','ML','account_id',md5('ai-account')::uuid,'external_listing_id','MLB-AI',
      'external_variation_id','VAR-AI','kind','status','payload',jsonb_build_object('status','active'),'idempotency_key',''),
    jsonb_build_object('channel','ML','account_id',md5('ai-account')::uuid,'external_listing_id','MLB-AI',
      'external_variation_id','VAR-AI-2','kind','status','payload',jsonb_build_object('status','paused'),'idempotency_key',''))::text),
    md5('review-partial')::uuid) as partial_proposal \gset
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'partial_proposal',(select proposal_hash from ai_action_proposals where id=:'partial_proposal'),false)->>'status'),
  'pending_external','multi-command listing starts pending external');
reset role;
update listing_commands set status='processing' where id in(select value::uuid from ai_action_executions execution,
  jsonb_array_elements_text(execution.external_references->'listing_command_ids') value where execution.proposal_id=:'partial_proposal');
update listing_commands set status='confirmed' where id=(select value::uuid from ai_action_executions execution,
  jsonb_array_elements_text(execution.external_references->'listing_command_ids') value where execution.proposal_id=:'partial_proposal'
  order by value limit 1);
update listing_commands set status='dead_letter',error_message='provider_rejected' where id=(select value::uuid from ai_action_executions execution,
  jsonb_array_elements_text(execution.external_references->'listing_command_ids') value where execution.proposal_id=:'partial_proposal'
  order by value desc limit 1);
select is((select status from ai_action_proposals where id=:'partial_proposal'),'partial_failure','mixed provider outcome is partial failure');
select is((select error_code from ai_action_executions where proposal_id=:'partial_proposal'),'partial_failure',
  'partial provider outcome is recorded on execution');
select is((select external_result->>'confirmed' from ai_action_executions where proposal_id=:'partial_proposal'),'1',
  'external result records confirmed count');
select is((select external_result->>'failed' from ai_action_executions where proposal_id=:'partial_proposal'),'1',
  'external result records provider failure count');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'partial_proposal',(select proposal_hash from ai_action_proposals where id=:'partial_proposal'),false)->>'status'),
  'partial_failure','authorized replay returns durable partial outcome');
reset role;

set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_listing_change',jsonb_build_object('commands_json',jsonb_build_array(jsonb_build_object(
    'channel','ML','account_id',md5('ai-account')::uuid,'external_listing_id','MLB-AI','external_variation_id','VAR-AI',
    'kind','status','payload',jsonb_build_object('status','paused'),'idempotency_key',''))::text),
    md5('review-deleted-command')::uuid) as deleted_command_proposal \gset
reset role;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'deleted_command_proposal',(select proposal_hash from ai_action_proposals
  where id=:'deleted_command_proposal'),false)->>'status'),'pending_external','deleted command starts pending external');
reset role;
delete from listing_commands where id=(select value::uuid from ai_action_executions execution,
  jsonb_array_elements_text(execution.external_references->'listing_command_ids') value
  where execution.proposal_id=:'deleted_command_proposal' limit 1);
select is((select status from ai_action_proposals where id=:'deleted_command_proposal'),'failed',
  'deleted marketplace command terminates proposal instead of hanging');
select is((select error_code from ai_action_executions where proposal_id=:'deleted_command_proposal'),'provider_error',
  'deleted marketplace command records provider failure');

delete from organization_members where organization_id=md5('inv-org')::uuid and user_id=md5('inv-user')::uuid;
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select throws_ok(format('select ai_execute_operational_action(%L,%L,false)',:'listing_proposal',
  (select proposal_hash from ai_action_proposals where id=:'listing_proposal')),'42501',null,
  'terminal replay revalidates current membership without result oracle');

select * from finish();
rollback;
