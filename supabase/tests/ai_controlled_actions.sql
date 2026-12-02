begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

update organization_members set business_role='manager' where user_id=md5('inv-user')::uuid;
insert into stock_balances(organization_id,variation_id,warehouse_id,sellable_physical)
values(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,10);

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
insert into ai_conversations(organization_id,title,source_permissions)
values(md5('inv-org')::uuid,'Ações controladas','{}') returning id as chat \gset

select plan(23);
select has_function('public','ai_prepare_operational_action',array['uuid','uuid','uuid','text','text','jsonb','uuid'],
  'trusted preparation RPC exists');
select has_function('public','ai_execute_operational_action',array['uuid','text','boolean'],
  'atomic authenticated execution RPC exists');
select throws_ok(format($$select ai_prepare_operational_action(%L,%L,%L,'model-a','propose_inventory_command',
  '{"operation":"adjust_in","variation_id":"%s","warehouse_id":"%s","quantity":2,"reason":"Contagem","destination_warehouse_id":null,"reservation_id":null,"unit_cost_minor":null,"receipt_source":null}',gen_random_uuid())$$,
  md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,md5('inv-var')::uuid,md5('origem')::uuid),
  '42501',null,'client cannot attest its own operational preview');

reset role;
set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_inventory_command',jsonb_build_object('operation','adjust_in','variation_id',md5('inv-var')::uuid,
  'warehouse_id',md5('origem')::uuid,'quantity',2,'reason','Contagem','destination_warehouse_id',null,
  'reservation_id',null,'unit_cost_minor',null,'receipt_source',null),md5('proposal')::uuid) as proposal \gset
reset role;
select is((select preview->'changes'->0->>'before' from ai_action_proposals where id=:'proposal'),'10',
  'preview freezes exact current value');
select is((select preview->'changes'->0->>'after' from ai_action_proposals where id=:'proposal'),'12',
  'preview calculates exact resulting value');
select is((select count(*) from stock_movements),0::bigint,'proposal performs no operational write');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select throws_ok(format('select ai_execute_operational_action(%L,%L,false)',:'proposal',repeat('0',64)),
  '22023',null,'wrong proposal hash fails closed');
select ai_execute_operational_action(:'proposal',(select proposal_hash from ai_action_proposals where id=:'proposal'),false) as result \gset
select is(:'result'::jsonb->>'status','succeeded','confirmed action succeeds');
reset role;
select is((select available from stock_balances where variation_id=md5('inv-var')::uuid),12,'verified stock readback matches preview');
select is((select count(*) from stock_movements),1::bigint,'exactly one trusted mutation executed');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'proposal',(select proposal_hash from ai_action_proposals where id=:'proposal'),false)->>'status'),
  'succeeded','idempotent replay returns durable result');
reset role;
select is((select count(*) from stock_movements),1::bigint,'idempotent replay does not mutate twice');

reset role;
set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_inventory_command',jsonb_build_object('operation','adjust_out','variation_id',md5('inv-var')::uuid,
  'warehouse_id',md5('origem')::uuid,'quantity',1,'reason','Contagem','destination_warehouse_id',null,
  'reservation_id',null,'unit_cost_minor',null,'receipt_source',null),md5('stale-proposal')::uuid) as stale \gset
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select apply_inventory_command(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,'adjust_in',1,
  'concurrent-change',auth.uid(),'Mudança concorrente');
select is((ai_execute_operational_action(:'stale',(select proposal_hash from ai_action_proposals where id=:'stale'),true)->>'status'),
  'stale','changed source invalidates exact consent');
reset role;
select is((select available from stock_balances where variation_id=md5('inv-var')::uuid),13,'stale proposal performs no mutation');

reset role;
set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_inventory_command',jsonb_build_object('operation','adjust_in','variation_id',md5('inv-var')::uuid,
  'warehouse_id',md5('origem')::uuid,'quantity',25,'reason','Lote','destination_warehouse_id',null,
  'reservation_id',null,'unit_cost_minor',null,'receipt_source',null),md5('mass-proposal')::uuid) as mass \gset
reset role;
select ok((select reinforced from ai_action_proposals where id=:'mass'),'mass operation requires reinforced confirmation');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select throws_ok(format('select ai_execute_operational_action(%L,%L,false)',:'mass',
  (select proposal_hash from ai_action_proposals where id=:'mass')),'22023',null,'reinforcement cannot be omitted');

reset role;
set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_warehouse_create',jsonb_build_object('name','Depósito IA'),md5('warehouse-proposal')::uuid) as warehouse_proposal \gset
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'warehouse_proposal',(select proposal_hash from ai_action_proposals
  where id=:'warehouse_proposal'),false)->>'status'),'succeeded','warehouse action dispatches through trusted RPC');
reset role;
select ok(exists(select from warehouses where organization_id=md5('inv-org')::uuid and name='Depósito IA'),
  'warehouse execution has verified readback');

set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_catalog_save',jsonb_build_object('product_id',null,'variation_id',null,'sku','AI-SKU','name','Produto IA',
    'ean',null,'cost_minor',500,'minimum_stock',1,'reorder_point',2,'maximum_stock',10),
  md5('catalog-proposal')::uuid) as catalog_proposal \gset
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'catalog_proposal',(select proposal_hash from ai_action_proposals
  where id=:'catalog_proposal'),false)->>'status'),'succeeded','catalog action dispatches through trusted RPC');
reset role;
select id as ai_variation from variations where organization_id=md5('inv-org')::uuid and sku='AI-SKU' \gset
select ok(:'ai_variation' is not null,'catalog execution has verified readback');

set local role service_role;
select ai_prepare_operational_action(md5('inv-org')::uuid,:'chat',md5('inv-user')::uuid,'model-a',
  'propose_bin_assignment',jsonb_build_object('variation_id',:'ai_variation'::uuid,'warehouse_id',md5('origem')::uuid,
    'bin_code','A-01'),md5('bin-proposal')::uuid) as bin_proposal \gset
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is((ai_execute_operational_action(:'bin_proposal',(select proposal_hash from ai_action_proposals
  where id=:'bin_proposal'),false)->>'status'),'succeeded','bin action dispatches through trusted RPC');
reset role;
select is((select bin from sku_locations where organization_id=md5('inv-org')::uuid and variation_id=:'ai_variation'::uuid
  and warehouse_id=md5('origem')::uuid),'A-01','bin execution has verified readback');

set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select ok(exists(select from organization_audit_log where action='ai.succeeded' and details->>'proposal_id'=:'proposal'),
  'verified result is audited');

select * from finish();
rollback;
