begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
\ir fixtures/inventory.psql
select md5('inv-org')::uuid as org,md5('inv-user')::uuid as operator_id,
  md5('center-admin')::uuid as admin_id,md5('center-viewer')::uuid as viewer_id,
  md5('center-account')::uuid as acc,md5('center-second')::uuid as second,
  md5('center-other')::uuid as other_org,md5('origem')::uuid as warehouse,
  md5('inv-var')::uuid as sku \gset

insert into auth.users(id) values(:'admin_id'),(:'viewer_id');
insert into organization_members(organization_id,user_id,role,business_role) values
  (:'org',:'admin_id','owner','administrator'),(:'org',:'viewer_id','viewer','viewer');
insert into organizations(id,name) values(:'other_org','Outra loja');
-- Same account UUID in a second organization, same inventory key for all three sellers.
insert into marketplace_accounts(organization_id,channel,id,name,status,capabilities) values
  (:'org','ML',:'acc','A principal','connected','["catalog.read","stock.read","shipping.read","orders.read"]'),
  (:'org','ML',:'second','B secundária','connected','["orders.read"]'),
  (:'other_org','ML',:'acc','Outra loja','connected','[]');
insert into ml_private.accounts(org,account,seller,actor,cipher,warehouse,expires_at) values
  (:'org',:'acc','601',:'admin_id','fixture',:'warehouse',now()+interval '1 hour'),
  (:'org',:'second','602',:'admin_id','fixture',:'warehouse',now()+interval '1 hour'),
  (:'other_org',:'acc','603',:'admin_id','fixture',null,now()+interval '1 hour');
insert into stock_balances(organization_id,variation_id,warehouse_id,sellable_physical,reserved,average_cost_minor)
  values(:'org',:'sku',:'warehouse',11,2,1250);
insert into listings values(:'org','ML',:'acc','MLB100','Produto FULL',99,'active');
insert into listing_variations(organization_id,channel,account_id,external_listing_id,external_variation_id,barcode)
  values(:'org','ML',:'acc','MLB100','42','7890000000000');
insert into listing_mappings values(:'org','ML',:'acc','MLB100','42',:'sku');
insert into ml_private.full_items(org,account,mlb,variant,inventory,meta) values
  (:'org',:'acc','MLB100','42','INV-A','{"title":"Produto FULL","variation":"Azul"}'),
  (:'org',:'second','MLB200','','INV-A','{"title":"Conta B"}'),
  (:'other_org',:'acc','MLB300','','INV-A','{"title":"Outra loja"}');
insert into ml_private.full_stock(org,account,inventory,stock,observed,plan) values
  (:'org',:'acc','INV-A','{"total":7,"available":6,"unavailable":1,"details":{"damaged":1}}',now(),
    '{"suggested":12,"urgency":"high","history":[]}'),
  (:'org',:'second','INV-A','{"total":888,"available":888}',now(),null),
  (:'other_org',:'acc','INV-A','{"total":999,"available":999}',now(),null);
insert into ml_private.full_operations(org,account,id,occurred,info) values
  (:'org',:'acc','op-1',now(),'{"id":"op-1","inventory":"INV-A","type":"sale","delta":-1}'),
  (:'other_org',:'acc','op-2',now(),'{"id":"op-2"}');
insert into ml_private.full_orders(org,account,id,day,modified,is_full,lines)
  select :'org',:'acc',ord,(now() at time zone 'America/Sao_Paulo')::date-age,now(),classified,
    '[{"id":"MLB100:42","qty":2,"gross":1200,"fee":120}]'::jsonb
    from (values('FULL-1',true,0),('FLEX-1',false,1),('pending',null,2),('old',true,95)) v(ord,classified,age);
insert into ml_private.automation_log(org,account,kind,event,at_time,total,errors) values
  (:'org',:'acc','full','completed',now()-interval '1 hour',14,1),
  (:'org',:'acc','orders','completed',now()-interval '2 hours',4,0),
  (:'other_org',:'acc','full','completed',now(),999,9);

create function pg_temp.center_data(section text) returns jsonb language sql as $$
  select full_data(md5('inv-org')::uuid,md5('center-account')::uuid,section)
$$;
create function pg_temp.center_save(cmd text,value jsonb) returns void language sql as $$
  select full_save(md5('inv-org')::uuid,md5('center-account')::uuid,cmd,value)
$$;
create function pg_temp.center_ticket(kind text,state text default 'open') returns jsonb language sql as $$
  select jsonb_build_object('id',md5('center-'||kind)::uuid,'kind',kind,'category',
    case kind when 'cost' then 'Armazenagem' else 'Avaria' end,'state',state,'item','MLB100:42',
    'notes','Conferido','ref','REF-A','qty',case kind when 'cost' then 0 else 1 end,
    'due','2026-12-10','value',case kind when 'cost' then 1099 end)
$$;

select plan(70);
select ok(not has_table_privilege('authenticated','ml_private.full_stock','select,insert,update,delete'),
  'sem acesso direto ao estoque remoto');
select ok(not has_function_privilege('authenticated','ml_private.queue_full(uuid,uuid,boolean)','execute'),
  'fila privada');
select ok(not exists(
  select from unnest(array['public.full_accounts(uuid)','public.full_data(uuid,uuid,text)',
    'public.full_save(uuid,uuid,text,jsonb)','public.full_action(uuid,uuid,text)','public.automation_center_v2(uuid)']) f
  where has_function_privilege('anon',f,'execute') or has_function_privilege('service_role',f,'execute')
    or not has_function_privilege('authenticated',f,'execute')), 'RPCs apenas para usuários autenticados');
set local role authenticated;
set local request.jwt.claim.sub=:'admin_id';
select full_accounts(:'org') as accounts \gset
select is(jsonb_array_length(:'accounts'::jsonb),2,'somente as duas contas da organização');
select is(:'accounts'::jsonb->0,jsonb_build_object('id',:'acc'::uuid,'name','A principal',
  'connected',true,'manage',true,'admin',true,'export',true),'conta conectada e permissões administrativas');
select pg_temp.center_data('overview') as overview \gset
select is(jsonb_array_length(:'overview'::jsonb->'items'),1,'catálogo limitado à conta ativa');
select ok(:'overview'::jsonb#>'{items,0}' @> '{"id":"MLB100:42","title":"Produto FULL","sku":"INV",
  "inventory":"INV-A","local":9,"cost":1250,"barcode":"7890000000000","total":7,"available":6,
  "unavailable":1,"details":{"damaged":1},"suggested":12,"urgency":"high"}',
  'saldo local líquido separado do saldo remoto, custo, código e sugestão');
select is(:'overview'::jsonb#>>'{items,0,mapped}',:'sku','vínculo local correto');
select is(:'overview'::jsonb->>'unknown','1','conta pedidos pendentes de classificação');
select is(:'overview'::jsonb->>'scanned','1','conta anúncios consultados da conta');
select is(jsonb_array_length(:'overview'::jsonb->'sales'),1,'visão geral exclui Flex, pendências e pedidos antigos');
select is(:'overview'::jsonb#>>'{sales,0,order}','FULL-1','inclui venda FULL');
select is(jsonb_array_length(pg_temp.center_data('costs')->'sales'),2,'custos permitem comparar FULL e Flex');
select is(pg_temp.center_data('history')->'movements',
  '[{"id":"op-1","inventory":"INV-A","type":"sale","delta":-1}]'::jsonb,'movimentação isolada');
select is(full_data(:'org',:'second','overview')#>>'{items,0,available}','888','mesmo inventário em conta distinta');
select is(pg_temp.center_data('settings')->'items','[]'::jsonb,'configurações não expõem catálogo');
select is(pg_temp.center_data('settings')->'settings',
  '{"days":30,"period":30,"lead":0,"safety":0,"idle":30,"aging":60}'::jsonb,'configurações padrão');
select is(full_accounts(:'other_org'),'[]'::jsonb,'não enumera contas de outra organização');
select throws_ok($$select full_data(md5('center-other')::uuid,md5('center-account')::uuid,'overview')$$,
  '42501',null,'bloqueia leitura cruzada apesar do UUID compartilhado');
select throws_ok($$select full_save(md5('center-other')::uuid,md5('center-account')::uuid,'record',pg_temp.center_ticket('issue'))$$,
  '42501',null,'bloqueia gravação entre lojas');
select throws_ok($$select full_action(md5('center-other')::uuid,md5('center-account')::uuid,'pause')$$,
  '42501',null,'bloqueia pausa entre lojas');
select throws_ok($$select automation_center_v2(md5('center-other')::uuid)$$,'42501',null,'bloqueia automações entre lojas');

select lives_ok($$select pg_temp.center_save('settings',
  '{"days":45,"period":90,"lead":4,"safety":7,"idle":60,"aging":120}')$$,'salva parâmetros');
select is(pg_temp.center_data('settings')->'settings',
  '{"days":45,"period":90,"lead":4,"safety":7,"idle":60,"aging":120}'::jsonb,'parâmetros persistidos');
select throws_ok($$select pg_temp.center_save('settings',
  '{"days":45,"period":90,"lead":4,"safety":7,"idle":60,"aging":366}')$$,'22023',null,'rejeita permanência fora do intervalo');
select throws_ok($$select pg_temp.center_save('record',pg_temp.center_ticket('cost')||'{"item":""}')$$,
 '22023','Registro inválido','custo exige produto da conta');
select throws_ok($$select pg_temp.center_save('record',pg_temp.center_ticket('cost')||'{"due":""}')$$,
 '22023','Registro inválido','custo exige competência');
select lives_ok($$select pg_temp.center_save('record',pg_temp.center_ticket('cost'))$$,'lançamento manual em centavos');
select is(pg_temp.center_data('costs')#>>'{tickets,0,value}','1099','leitura de centavos sem arredondamento');
select lives_ok($$select pg_temp.center_save('record',pg_temp.center_ticket('cost','cancelled'))$$,'cancela lançamento');
select throws_ok($$select pg_temp.center_save('record',pg_temp.center_ticket('cost'))$$,
  '22023',null,'lançamento encerrado não reabre');
select is(full_data(:'org',:'second','costs')->'tickets','[]'::jsonb,'registros internos não atravessam contas');
select is(full_data(:'org',:'second','settings')#>>'{settings,days}','30','parâmetros independentes');

-- Only state changes. Neither the scheduler nor the manual sync is invoked.
select is(full_action(:'org',:'acc','pause'),'{"queued":0}'::jsonb,'pausa sem enfileirar');
select is(pg_temp.center_data('overview')->'paused','true'::jsonb,'leitura observa a pausa');
select is(full_data(:'org',:'second','overview')->'paused','false'::jsonb,'segunda conta permanece ativa');
select automation_center_v2(:'org') as paused_center \gset
select is(jsonb_array_length(:'paused_center'::jsonb->'accounts'),2,'central limita contas por organização');
select ok(:'paused_center'::jsonb#>'{accounts,0,routines}' @> '[{"kind":"full","configured":true,"minutes":5,
  "paused":true,"running":false,"stalled":false,"total":14,"errors":1,"next":null},{"kind":"orders"}]',
  'rotina FULL configurada e pausada ao lado de pedidos');
select ok(:'paused_center'::jsonb#>'{accounts,0,history}' @> '[{"kind":"full","event":"pause"},
  {"kind":"full","event":"completed","total":14},{"kind":"orders","event":"completed","total":4}]',
  'preserva histórico legado e integra histórico FULL');
select ok(not (:'paused_center'::jsonb#>'{accounts,0,history}' @> '[{"kind":"full","total":999}]'),
  'histórico não cruza organizações');
select ok(:'paused_center'::jsonb#>'{accounts,1,routines}' @> '[{"kind":"full","configured":false,"paused":false}]',
  'segunda conta sem permissões externas suficientes');
select ok(not (automation_center(:'org')#>'{accounts,0,routines}' @> '[{"kind":"full"}]'),'cliente legado preservado');
select is(full_action(:'org',:'acc','resume'),'{"queued":0}'::jsonb,'retoma sem enfileirar');
select ok(automation_center_v2(:'org')#>'{accounts,0,routines}' @> '[{"kind":"full","paused":false}]',
  'rotina retomada');
select ok(automation_center_v2(:'org')#>'{accounts,0,history}' @> '[{"kind":"full","event":"resume"}]',
  'retomada registrada');
select throws_ok($$select full_action(md5('inv-org')::uuid,md5('center-account')::uuid,'invalid')$$,
  '22023',null,'comando desconhecido recusado');

set local request.jwt.claim.sub=:'operator_id';
select ok(full_accounts(:'org')->0 @> '{"manage":true,"admin":false,"export":false}','permissões do operador');
select throws_ok($$select full_action(md5('inv-org')::uuid,md5('center-account')::uuid,'pause')$$,
  '42501',null,'operador não pausa automação');
select throws_ok($$select pg_temp.center_save('settings','{}')$$,'42501',null,'operador não altera parâmetros');
select throws_ok($$select pg_temp.center_save('record',pg_temp.center_ticket('cost'))$$,
  '42501',null,'operador não lança custos');
select throws_ok($$select pg_temp.center_save('record',pg_temp.center_ticket('withdrawal')||'{"qty":0}')$$,
  '22023',null,'retirada exige unidades');
select lives_ok($$select pg_temp.center_save('record',pg_temp.center_ticket('withdrawal'))$$,
  'operador acompanha retirada internamente');
select lives_ok($$select pg_temp.center_save('record',pg_temp.center_ticket('issue'))$$,'operador abre divergência');
select lives_ok($$select pg_temp.center_save('record',pg_temp.center_ticket('issue','closed'))$$,'operador encerra divergência');
select ok(pg_temp.center_data('issues')->'tickets' @> '[{"kind":"issue","state":"closed","item":"MLB100:42"}]',
  'leitura traz divergência encerrada');
select is(pg_temp.center_data('stock')->'tickets','[]'::jsonb,'estoque não carrega registros internos');

select full_shipment_action(:'org',:'acc','create',jsonb_build_object('id',md5('center-shipment')::uuid,
  'reference','ENV-1','center','FC','appointment','2027-01-02T12:00',
  'boxes','[{"code":"CX1","weight":1,"length":20,"width":10,"height":5}]'::jsonb,
  'lines','[{"id":"MLB100:42","box":"CX1","qty":2,"checked":0,"received":0}]'::jsonb)) as draft \gset
select is(pg_temp.center_data('shipments')->'shipments',jsonb_build_array(:'draft'::jsonb),'remessa lida pela central');
select is(pg_temp.center_data('sales')->'shipments','[]'::jsonb,'vendas dispensam remessas');

set local request.jwt.claim.sub=:'viewer_id';
select ok(full_accounts(:'org')->0 @> '{"manage":false,"admin":false,"export":false}','perfil somente leitura');
select is(pg_temp.center_data('stock')#>>'{items,0,available}','6','leitor vê saldo remoto');
select throws_ok($$select pg_temp.center_save('record',pg_temp.center_ticket('issue'))$$,
  '42501',null,'leitor não grava');
select ok(not (automation_center_v2(:'org')#>'{accounts,0,routines}' @> '[{"kind":"full"}]'),
  'sem sync.read não vê automação FULL');
reset role;
select is((select count(*) from organization_audit_log where organization_id=:'org'
  and actor_id=:'admin_id' and action in ('full.settings','full.record','full.pause','full.resume')),
  5::bigint,'auditoria registra parâmetros, custo, cancelamento e controles');
select is((select count(*) from ml_private.full_control where cycle is not null or queued is not null),
  0::bigint,'nenhum ciclo disparado');
select is((select count(*) from stock_movements where organization_id=:'org'),0::bigint,
  'leituras, registros e rascunho não movimentam o estoque ERP');
-- Simulate timestamps only, without queuing work or running any scheduled job.
update ml_private.full_control set queued=now()-interval '1 minute' where (org,account)=(:'org',:'acc');
set local role authenticated;
set local request.jwt.claim.sub=:'admin_id';
select is(pg_temp.center_data('overview')->'pending','true'::jsonb,'ciclo recente aparece pendente');
select ok(automation_center_v2(:'org')#>'{accounts,0,routines}' @>
  '[{"kind":"full","running":true,"stalled":false}]','central identifica ciclo recente');
reset role;
update ml_private.full_control set queued=now()-interval '4 minutes' where (org,account)=(:'org',:'acc');
set local role authenticated;
select is(pg_temp.center_data('overview')->'pending','false'::jsonb,'ciclo expirado não fica pendente');
select is(pg_temp.center_data('overview')->'errors','["timeout"]'::jsonb,'leitura sinaliza expiração');
select ok(automation_center_v2(:'org')#>'{accounts,0,routines}' @>
  '[{"kind":"full","running":false,"stalled":true}]','central sinaliza expiração');
select * from finish();
rollback;
