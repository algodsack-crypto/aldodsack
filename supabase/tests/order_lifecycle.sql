\set ON_ERROR_STOP on
begin;
\ir fixtures/inventory.psql
update organization_members set business_role='manager';
insert into warehouses(id,organization_id,name)
 values ('ffffffff-ffff-ffff-ffff-ffffffffffff',md5('inv-org')::uuid,'Sem saldo');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select * from apply_inventory_command(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,
 'adjust_in',5,'seed',auth.uid(),'Contagem');
create function pg_temp.event(ord text, event text, state text) returns uuid language sql as $$
 select apply_order_event(md5('inv-org')::uuid,'ML',ord,event,state,jsonb_build_array(jsonb_build_object(
 'variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',2)));
$$;
create function pg_temp.balance(physical integer, held integer) returns void language plpgsql as $$
begin
 if not exists(select from stock_balances where sellable_physical=$1 and reserved=$2) then
 raise exception 'Saldo incorreto, esperado físico %, reservado %', physical,held;
 end if;
end $$;
select pg_temp.event('A','1','pending');
select pg_temp.event('A','1','pending');
select pg_temp.balance(5,2);
do $$
declare item order_items; op text;
begin
 select * into strict item from order_items;
 foreach op in array array['release','capture'] loop
   begin
     perform apply_inventory_command(item.organization_id,item.variation_id,item.warehouse_id,
       op,1,'direct-' || op,auth.uid(),null,null,item.reservation_id);
     raise exception 'Reserva do pedido consumida diretamente: %',op;
   exception when insufficient_privilege then null; end;
 end loop;
 if (select remaining from stock_reservations where id=item.reservation_id)<>2
    or (select status from orders where id=item.order_id)<>'pending'
    or (select count(*) from stock_movements)<>2 then raise exception 'Reserva alterada'; end if;
end $$;
select pg_temp.balance(5,2);
do $$
declare
  known uuid := (select reservation_id from order_items);
  candidate uuid;
begin
  perform set_config('request.jwt.claim.sub',md5('outsider')::uuid::text,true);
  foreach candidate in array array[known,md5('unknown-reservation')::uuid] loop
    begin
      perform apply_inventory_command(md5('inv-org')::uuid,md5('inv-var')::uuid,md5('origem')::uuid,
        'release',1,'denied',auth.uid(),null,null,candidate);
      raise exception 'Nonmember command accepted';
    exception when insufficient_privilege then
      if sqlerrm <> 'Sem permissão para movimentar estoque' then
        raise exception 'Unexpected nonmember denial: %',sqlerrm;
      end if;
    end;
  end loop;
  perform set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
end $$;
select pg_temp.event('A','2','cancelled');
select pg_temp.balance(5,0);
select pg_temp.event('B','3','pending');
select pg_temp.event('B','4','paid');
select pg_temp.balance(3,0);
select pg_temp.event('B','5','shipped');
select pg_temp.event('B','6','cancelled');
select pg_temp.balance(3,0);
do $$begin
 perform pg_temp.event('B','7','return_sellable');
 raise exception 'Aceitou devolução sem recebimento';
exception when invalid_parameter_value then null; end$$;
select pg_temp.event('B','8','return_received');
select pg_temp.balance(3,0);
select pg_temp.event('B','9','return_sellable');
select pg_temp.event('B','9','return_sellable');
select pg_temp.balance(5,0);
select pg_temp.event('C','10','paid');
select pg_temp.event('C','11','cancelled');
select pg_temp.balance(3,0);
do $$begin
 if (select status from orders where external_order_id='C') <> 'cancellation_review' then
   raise exception 'Cancelamento sem revisão'; end if;
end$$;
select pg_temp.event('C','late','shipped');
do $$begin
 if (select status from orders where external_order_id='C') <> 'return_requested' then
   raise exception 'Envio atrasado ignorado'; end if;
end$$;
select pg_temp.balance(3,0);
select pg_temp.event('C','receipt','return_received');
select pg_temp.event('C','inspection','return_sellable');
select pg_temp.event('E','paid','paid');
select pg_temp.event('E','hold','cancelled');
reset role;
update organization_members set business_role='operator';
set local role authenticated;
do $$begin
 perform pg_temp.event('E','verified','cancelled_before_dispatch');
 raise exception 'Confirmação sem autorização';
exception when insufficient_privilege then null; end$$;
reset role;
update organization_members set role='owner';
set local role authenticated;
select pg_temp.event('E','verified','cancelled_before_dispatch');
select pg_temp.event('E','verified','cancelled_before_dispatch');
select pg_temp.balance(5,0);
select pg_temp.event('D','12','paid');
select pg_temp.event('D','13','shipped');
select pg_temp.event('D','14','return_received');
select pg_temp.event('D','15','return_unsellable');
select pg_temp.balance(3,0);
do $$begin
 perform pg_temp.event('D','15','return_sellable');
 raise exception 'Aceitou reutilização conflitante';
exception when invalid_parameter_value then null; end$$;
do $$begin
 if (select count(*) from order_events)<>20 then raise exception 'Eventos duplicados ou ausentes'; end if;
 if (select count(*) from stock_movements)<>11 then raise exception 'Movimentos duplicados ou ausentes'; end if;
end$$;
do $$
declare
 item jsonb := jsonb_build_object('variation_id',md5('inv-var')::uuid,'warehouse_id',md5('origem')::uuid,'quantity',2);
begin
 begin
   perform apply_order_event(md5('inv-org')::uuid,'ML','bad','1','paid',jsonb_build_array(item || '{"quantity":"2"}'));
   raise exception 'Quantidade em texto aceita';
 exception when invalid_parameter_value then null; end;
 begin
   perform apply_order_event(md5('inv-org')::uuid,'ML','multi','1','pending',jsonb_build_array(item,
     item || jsonb_build_object('warehouse_id','ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid)));
   raise exception 'Reserva sem saldo';
 exception when check_violation then null; end;
 if exists(select from orders where external_order_id in ('multi','bad')) or
    (select count(*) from stock_movements)<>11 then raise exception 'Gravação parcial'; end if;
end $$;
select pg_temp.balance(3,0);
reset role;
update organization_members set role='viewer';
set local role authenticated;
do $$begin
 perform pg_temp.event('D','15','return_unsellable');
 raise exception 'Leitor repetiu evento';
exception when insufficient_privilege then null; end$$;
rollback;
