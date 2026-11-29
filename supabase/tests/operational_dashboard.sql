begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(5);
\ir fixtures/inventory.psql
insert into marketplace_accounts(organization_id,channel,id,name)
values(md5('inv-org')::uuid,'ML',md5('dash-ml')::uuid,'Conta');
insert into listings values(md5('inv-org')::uuid,'ML',md5('dash-ml')::uuid,'MLB1','Sem vínculo',10,'active');
insert into listing_variations values(md5('inv-org')::uuid,'ML',md5('dash-ml')::uuid,'MLB1','');
insert into stock_balances values(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,0,0);

select is((select out_of_stock from operational_dashboard where organization_id=md5('inv-org')::uuid),1::bigint,'conta SKU sem saldo');
select is((select unmapped from operational_dashboard where organization_id=md5('inv-org')::uuid),1::bigint,'conta anúncio sem vínculo');
select is((select count(*) from replenishment_alerts where organization_id=md5('inv-org')::uuid and kind='stockout'),1::bigint,'gera alerta de ruptura');
select is((select count(*) from replenishment_alerts where organization_id=md5('inv-org')::uuid and kind='unmapped'),1::bigint,'gera alerta sem vínculo');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::text,true);
select is((select count(*) from operational_dashboard),1::bigint,'visão respeita organização do usuário');
select * from finish();
rollback;
