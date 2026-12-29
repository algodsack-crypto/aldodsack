begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql

create function pg_temp.uid_for(name text) returns uuid language sql immutable as $$select md5(name)::uuid$$;
insert into auth.users(id) values(pg_temp.uid_for('full-viewer')), (pg_temp.uid_for('full-manager'));
insert into organization_members(organization_id,user_id,role,business_role) values
  (pg_temp.uid_for('inv-org'),pg_temp.uid_for('full-viewer'),'viewer','viewer'),
  (pg_temp.uid_for('inv-org'),pg_temp.uid_for('full-manager'),'owner','manager');
insert into marketplace_accounts(organization_id,channel,id,name,status)
  select pg_temp.uid_for('inv-org'),'ML',pg_temp.uid_for(n),n,'connected' from unnest(array['full-a','full-b']) n;
insert into ml_private.accounts(org,account,seller,actor,cipher,warehouse)
  select pg_temp.uid_for('inv-org'),pg_temp.uid_for(n),n,pg_temp.uid_for('inv-user'),'fixture',pg_temp.uid_for('origem')
  from unnest(array['full-a','full-b']) n;
insert into stock_balances(organization_id,variation_id,warehouse_id,sellable_physical,average_cost_minor)
  values(pg_temp.uid_for('inv-org'),pg_temp.uid_for('inv-var'),pg_temp.uid_for('origem'),5,123);
insert into variations(id,organization_id,product_id,sku)
  values(pg_temp.uid_for('full-kit'),pg_temp.uid_for('inv-org'),pg_temp.uid_for('inv-prod'),'KIT-FULL');
insert into kit_components values(pg_temp.uid_for('inv-org'),pg_temp.uid_for('full-kit'),pg_temp.uid_for('inv-var'),2);
insert into listings(organization_id,channel,account_id,external_listing_id,title,price,status)
  select pg_temp.uid_for('inv-org'),'ML',pg_temp.uid_for('full-a'),n,n,1,'active'
  from unnest(array['MLB1','MLB2','MLB3','MLB4','MLB5']) n;
insert into listing_variations(organization_id,channel,account_id,external_listing_id,external_variation_id)
  select organization_id,channel,account_id,external_listing_id,case external_listing_id when 'MLB2' then '7' else '' end
  from listings where account_id=pg_temp.uid_for('full-a');
insert into listing_mappings(organization_id,channel,account_id,external_listing_id,external_variation_id,variation_id)
  select organization_id,channel,account_id,external_listing_id,external_variation_id,
    pg_temp.uid_for(case external_listing_id when 'MLB2' then 'full-kit' else 'inv-var' end)
  from listing_variations where account_id=pg_temp.uid_for('full-a') and external_listing_id<>'MLB5';
insert into ml_private.full_items(org,account,mlb,variant,inventory,restricted)
  select organization_id,account_id,external_listing_id,external_variation_id,
    case when external_listing_id<>'MLB4' then 'INV-'||external_listing_id end,external_listing_id='MLB3'
  from listing_variations where account_id=pg_temp.uid_for('full-a');

create function pg_temp.act(cmd text,extra jsonb default '{}',name text default 'one',acct text default 'full-a')
returns jsonb language sql as $$
  select public.full_shipment_action(pg_temp.uid_for('inv-org'),pg_temp.uid_for(acct),cmd,
    jsonb_build_object('id',pg_temp.uid_for(name))||extra)
$$;
create function pg_temp.draft(name text default 'one',item text default 'MLB1:') returns jsonb language sql as $$
  select pg_temp.act('create',jsonb_build_object('reference','','center','','appointment','',
    'boxes','[{"code":"A","weight":1.2,"length":12,"width":10,"height":8},
              {"code":"B","weight":2,"length":15,"width":12,"height":9}]'::jsonb,
    'lines',jsonb_build_array(jsonb_build_object('id',item,'box','A','qty',2,'checked',0,'received',0),
      '{"id":"MLB1:","box":"B","qty":1,"checked":0,"received":0}'::jsonb)),name)
$$;
create function pg_temp.step(target text,name text default 'one',extra jsonb default '{}') returns jsonb language sql as $$
  select pg_temp.act('status',jsonb_build_object('status',target)||extra,name)
$$;
create function pg_temp.scan(code text,n integer) returns jsonb language sql as $$
  select pg_temp.act('scan',jsonb_build_object('item','MLB1:','box',code,'token',pg_temp.uid_for('token'||n)))
$$;
create function pg_temp.receive(target text,n integer,m integer) returns jsonb language sql as $$
  select pg_temp.step(target,'one',jsonb_build_object('lines',jsonb_build_array(
    jsonb_build_object('id','MLB1:','box','A','qty',2,'checked',2,'received',n),
    jsonb_build_object('id','MLB1:','box','B','qty',1,'checked',1,'received',m))))
$$;
create function pg_temp.state() returns integer[] language sql as $$
  select array[sellable_physical,reserved,available] from stock_balances where warehouse_id=pg_temp.uid_for('origem')
    and variation_id=pg_temp.uid_for('inv-var')
$$;

select no_plan();
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user'),true);
select is(full_shipments(pg_temp.uid_for('inv-org'),pg_temp.uid_for('full-a')),'[]'::jsonb,'lista vazia');
select throws_ok($$select full_shipments(pg_temp.uid_for('other-org'),pg_temp.uid_for('full-a'))$$,
  '42501',null,'organização alheia');
select throws_ok($$select * from ml_private.full_allocations$$,'42501',null,'sem acesso direto');
select throws_ok($$select pg_temp.act('create','{"boxes":[],"lines":[]}')$$,'22023',null,'caixas vazias');
select throws_ok($$select pg_temp.act('create','{"boxes":[{"code":"A","weight":0,"length":1,"width":1,"height":1}],
  "lines":[{"id":"MLB1:","box":"A","qty":1}]}')$$,'22023',null,'peso inválido');
select throws_ok($$select pg_temp.act('create','{"boxes":[{"code":"A","weight":1,"length":1,"width":1,"height":1}],
  "lines":[{"id":"MLB1:","box":"A","qty":1,"checked":1}]}')$$,'22023',null,'sem conferência forjada');
select throws_ok($$select pg_temp.act('create','{"boxes":[{"code":"A","weight":1,"length":1,"width":1,"height":1}],
  "lines":[{"id":"MLB1:","box":"A","qty":1},{"id":"MLB1:","box":"A","qty":1}]}')$$,'22023',null,'linha duplicada');
select is(pg_temp.draft()->>'status','draft','cria rascunho');
select is(jsonb_array_length(pg_temp.draft()->'history'),1,'reenvio não duplica remessa ou histórico');
select throws_ok($$select pg_temp.draft('one','MLB2:7')$$,'22023',null,'id repetido com conteúdo divergente');
select is(pg_temp.state(),array[5,0,5],'rascunho não reserva');
select is(full_shipments(pg_temp.uid_for('inv-org'),pg_temp.uid_for('full-b')),'[]'::jsonb,'lista isolada por conta');
select throws_ok($$select pg_temp.act('status','{"status":"preparing"}','one','full-b')$$,
  '42501',null,'outra conta não movimenta remessa');
select set_config('request.jwt.claim.sub',md5('full-viewer'),true);
select is(jsonb_array_length(full_shipments(pg_temp.uid_for('inv-org'),pg_temp.uid_for('full-a'))),1,'leitor consulta');
select throws_ok($$select pg_temp.step('preparing')$$,'42501',null,'leitor não reserva');
select set_config('request.jwt.claim.sub',md5('inv-user'),true);
select throws_ok($$select pg_temp.step('transit')$$,'23514',null,'sem despacho direto');
select is(pg_temp.draft('restricted','MLB3:')->>'status','draft','rascunho sem movimentação');
select throws_ok($$select pg_temp.step('preparing','restricted')$$,'23514',null,'restrição impede reserva');
select is(pg_temp.draft('unconfirmed','MLB4:')->>'status','draft','item sem inventário');
select throws_ok($$select pg_temp.step('preparing','unconfirmed')$$,'23514',null,'inventário obrigatório');
select is(pg_temp.draft('unmapped','MLB5:')->>'status','draft','item sem vínculo');
select throws_ok($$select pg_temp.step('preparing','unmapped')$$,'23514',null,'vínculo obrigatório');
select is(pg_temp.draft('kit','MLB2:7')->>'status','draft','kit com variação');
select is(pg_temp.step('preparing','kit')->>'status','preparing','reserva componentes e avulso juntos');
select is(pg_temp.state(),array[5,5,0],'kit expandido');
select throws_ok($$select pg_temp.step('preparing')$$,'23514',null,'estoque insuficiente');
select is(pg_temp.step('cancelled','kit')->>'status','cancelled','cancelamento libera componentes');
select is(pg_temp.state(),array[5,0,5],'estoque liberado');
select is(pg_temp.step('preparing')->>'status','preparing','operador reserva');
select is(pg_temp.step('preparing')->>'status','preparing','reserva idempotente');
select is(pg_temp.state(),array[5,3,2],'reserva consolidada por SKU');
select set_config('request.jwt.claim.sub',md5('full-manager'),true);
select throws_ok($$select * from apply_inventory_command(pg_temp.uid_for('inv-org'),pg_temp.uid_for('inv-var'),
  pg_temp.uid_for('origem'),'release',1,'manual',auth.uid(),null,null,
  (select id from stock_reservations where remaining>0))$$,'42501',null,'bloqueia liberação manual');
select throws_ok($$select * from apply_inventory_command(pg_temp.uid_for('inv-org'),pg_temp.uid_for('inv-var'),
  pg_temp.uid_for('origem'),'capture',1,'manual',auth.uid(),null,null,
  (select id from stock_reservations where remaining>0))$$,'42501',null,'bloqueia captura manual');
select set_config('request.jwt.claim.sub',md5('inv-user'),true);
select is(pg_temp.step('awaiting')->>'status','awaiting','aguarda autorização');
select throws_ok($$select pg_temp.step('scheduled')$$,'23514',null,'autorização incompleta');
select is(pg_temp.step('scheduled','one','{"reference":"REF-1","center":"FC","appointment":"2027-02-03T12:00"}')->>'status',
  'scheduled','agendamento confirmado');
select throws_ok($$select pg_temp.step('ready')$$,'23514',null,'exige conferência');
select throws_ok($$select pg_temp.scan('C',1)$$,'23514',null,'caixa incorreta');
select is(pg_temp.scan('A',1)#>>'{lines,0,checked}','1','leitura unitária');
select is(pg_temp.scan('A',1)#>>'{lines,0,checked}','1','token reapresentado');
select throws_ok($$select pg_temp.scan('B',1)$$,'22023',null,'token reutilizado para outra caixa');
select is(pg_temp.scan('A',2)#>>'{lines,0,checked}','2','segunda leitura');
select throws_ok($$select pg_temp.scan('A',3)$$,'23514',null,'limite por caixa');
select is(pg_temp.scan('B',3)#>>'{lines,1,checked}','1','mesmo SKU em outra caixa');
select is(pg_temp.step('ready')->>'status','ready','pronto para expedição');
reset role;
update ml_private.full_items set restricted=true where mlb='MLB1';
set local role authenticated;
select throws_ok($$select pg_temp.step('transit')$$,'23514',null,'revalida restrição no despacho');
select is(pg_temp.state(),array[5,3,2],'falha de despacho preserva saldo e reserva');
reset role;
update ml_private.full_items set restricted=false where mlb='MLB1';
set local role authenticated;
select is(pg_temp.step('transit')->>'status','transit','despacho pelo operador com transfer');
select is(pg_temp.step('transit')->>'status','transit','reenvio do despacho');
select is(pg_temp.state(),array[2,0,2],'captura única');
select throws_ok($$select pg_temp.step('cancelled')$$,'23514',null,'sem cancelamento pós-despacho');
select is(pg_temp.receive('received',1,0)#>>'{lines,0,received}','1','recebimento parcial');
select is(pg_temp.receive('checking',1,0)->>'status','checking','conferência de entrada');
select throws_ok($$select pg_temp.receive('checking',0,0)$$,'23514',null,'acumulado não regride');
select throws_ok($$select pg_temp.receive('checking',2,2)$$,'23514',null,'excesso por caixa rejeitado');
select throws_ok($$select pg_temp.receive('finished',1,0)$$,'23514',null,'não finaliza faltantes');
select is(pg_temp.step('discrepancy')#>>'{lines,0,received}','1','divergência preserva parcial e reverte excesso');
select is(pg_temp.receive('finished',2,1)->>'status','finished','regulariza divergência');
select is(jsonb_array_length(pg_temp.receive('finished',2,1)->'history'),10,'histórico sem duplicatas');
select is(pg_temp.state(),array[2,0,2],'recebimento não altera saldo local');
select is((select count(*) from stock_balances),1::bigint,'nenhum saldo FULL local');
select is((select count(*) from stock_movements where operation='capture' and cost_minor=123),1::bigint,'custo no despacho');
select is((select count(*) from inventory_outbox),4::bigint,'um evento por movimento efetivo');
reset role;
select is((select count(*) from organization_audit_log where action like 'full.shipment.%'
  and details->>'shipment_id'=pg_temp.uid_for('one')::text),13::bigint,'audita etapas e três leituras efetivas');
select is((select sum(dispatched-received) from ml_private.full_shipment_lines where shipment=pg_temp.uid_for('one')),
  0::bigint,'sem trânsito após conclusão');
select * from finish();
rollback;
