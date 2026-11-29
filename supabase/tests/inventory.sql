begin;
create extension if not exists pgtap with schema extensions;
set local search_path = public, extensions;
\ir fixtures/inventory.psql
update organization_members set business_role='manager';
insert into auth.users(id) values (md5('outro-ator')::uuid);
insert into organization_members(organization_id,user_id,role,business_role)
 values (md5('inv-org')::uuid,md5('outro-ator')::uuid,'member','manager');
insert into organizations values (md5('outra-loja')::uuid,'Outra loja');
insert into warehouses values (md5('externo')::uuid,md5('outra-loja')::uuid,'Depósito externo');
select plan(21);
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
create function pg_temp.cmd(op text, qty integer, key text, why text default null, dest uuid default null, reservation uuid default null)
returns table(movement_id uuid,new_available integer) language sql as $$
 select * from public.apply_inventory_command(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,
 op,qty,key,auth.uid(),why,dest,reservation);
$$;
select is((select new_available from pg_temp.cmd('adjust_in',3,'init','Contagem')),3,'entrada');
select is((select new_available from pg_temp.cmd('transfer',1,'move',null,md5('destino')::uuid)),2,'transferência debita origem');
select is((select available from stock_balances where warehouse_id=md5('destino')::uuid),1,'transferência credita destino');
select is((select new_available from pg_temp.cmd('adjust_in',3,'init','Contagem')),3,'repetição devolve resultado original');
select is((select count(*) from stock_movements),2::bigint,'sem movimento duplicado');
select throws_ok($$select * from pg_temp.cmd('adjust_out',1,'missing')$$,'22023',null,'exige motivo');
select throws_ok($$select * from pg_temp.cmd('sale',-1,'negative')$$,'22023',null,'quantidade negativa');
select is((select new_available from pg_temp.cmd('reserve',2,'hold')),0,'reserva reduz disponível');
select throws_ok($$select * from pg_temp.cmd('sale',1,'oversell')$$,'23514',null,'reserva protege saldo');
select is((select new_available from pg_temp.cmd('release',2,'release',null,null,(select id from stock_reservations))),2,'liberação');
select throws_ok($$select * from pg_temp.cmd('sale',1,'init')$$,'22023',null,'chave com dados diferentes');
-- Both identities can write. Only the mismatch with the verified subject should deny this call.
select throws_ok($$
  select * from public.apply_inventory_command(
    md5('inv-org')::uuid, md5('inv-var')::uuid, md5('origem')::uuid,
    'sale', 1, 'ator-divergente', md5('outro-ator')::uuid, null
  )
$$,'42501',null,'RPC recusa ator diferente do usuário autenticado');
select is((select count(*) from stock_movements where idempotency_key='ator-divergente'),
  0::bigint,'ator divergente não gera movimento');

select throws_ok($$select * from pg_temp.cmd('transfer',1,'entre-lojas',null,md5('externo')::uuid)$$,
  '23503',null,'depósito de outra organização é recusado');
-- Inspect both tenants, including rows the caller could not see through RLS.
reset role;
select is((select sellable_physical from stock_balances where warehouse_id=md5('origem')::uuid),
  2,'falha na transferência reverte débito da origem');
select is((select count(*) from stock_balances where warehouse_id=md5('externo')::uuid),
  0::bigint,'falha na transferência não cria saldo no destino');
select is((select count(*) from stock_movements where idempotency_key='entre-lojas'),
  0::bigint,'falha na transferência não gera movimento');
set local role authenticated;
select throws_ok($$update stock_balances set reserved=0$$,'42501',null,'sem escrita direta');
reset role;
update organization_members set role='viewer' where user_id=md5('inv-user')::uuid;
set local role authenticated;
select throws_ok($$select * from pg_temp.cmd('sale',1,'viewer')$$,'42501',null,'leitor não movimenta');
select set_config('request.jwt.claim.sub',md5('externo')::uuid::text,true);
select is((select count(*) from stock_movements),0::bigint,'isolamento de leitura');
select throws_ok($$select * from pg_temp.cmd('sale',1,'externo')$$,'42501',null,'isolamento de escrita');
select * from finish();
rollback;
