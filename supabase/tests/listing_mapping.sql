\set ON_ERROR_STOP on
begin;
\ir fixtures/inventory.psql
insert into organizations values (md5('other-org')::uuid,'Outra loja');
insert into products values (md5('other-prod')::uuid,md5('other-org')::uuid,'Outro produto');
insert into variations values (md5('other-var')::uuid,md5('other-org')::uuid,md5('other-prod')::uuid,'INV');
insert into marketplace_accounts (organization_id, channel, id, name) values
  (md5('inv-org')::uuid,'ML',md5('ml')::uuid,'Conta ML'),
  (md5('inv-org')::uuid,'Shopee',md5('shopee')::uuid,'Conta Shopee'),
  (md5('other-org')::uuid,'ML',md5('other')::uuid,'Outra conta');
insert into listings values
  (md5('inv-org')::uuid,'ML',md5('ml')::uuid,'42','Caneca ML',29.90,'active'),
  (md5('inv-org')::uuid,'Shopee',md5('shopee')::uuid,'42','Caneca Shopee',39.90,'paused'),
  (md5('other-org')::uuid,'ML',md5('other')::uuid,'42','Outra caneca',99.90,'active');
insert into listing_variations values
  (md5('inv-org')::uuid,'ML',md5('ml')::uuid,'42','V1'),
  (md5('inv-org')::uuid,'Shopee',md5('shopee')::uuid,'42','V1'),
  (md5('inv-org')::uuid,'Shopee',md5('shopee')::uuid,'42','V2'),
  (md5('other-org')::uuid,'ML',md5('other')::uuid,'42','V1');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);

do $$
declare
  org uuid := md5('inv-org')::uuid;
  sku uuid := md5('inv-var')::uuid;
  account uuid := md5('ml')::uuid;
begin
  insert into listing_mappings values
    (org,'ML',account,'42','V1',sku),
    (org,'Shopee',md5('shopee')::uuid,'42','V1',sku);
  begin
    insert into listing_mappings values (org,'ML',account,'42','V1',sku);
    raise exception 'Accepted duplicate mapping';
  exception when unique_violation then null;
  end;
  begin
    insert into listing_mappings values (org,'Shopee',md5('shopee')::uuid,'42','V2',md5('other-var')::uuid);
    raise exception 'Accepted cross-tenant SKU';
  exception when foreign_key_violation then null;
  end;
  begin
    insert into listing_mappings values (org,'ML',md5('other')::uuid,'42','V1',sku);
    raise exception 'Accepted cross-tenant listing';
  exception when foreign_key_violation then null;
  end;
  begin
    perform apply_inventory_command(org,sku,md5('origem')::uuid,'adjust_in',9,'seed',auth.uid(),' ');
    raise exception 'Accepted blank adjustment reason';
  exception when invalid_parameter_value then null;
  end;
  perform apply_inventory_command(org,sku,md5('origem')::uuid,'adjust_in',9,'seed',auth.uid(),'Contagem');
  perform apply_inventory_command(org,sku,md5('origem')::uuid,'reserve',3,'reserve',auth.uid());
  perform apply_inventory_command(org,sku,md5('destino')::uuid,'adjust_in',1,'extra',auth.uid(),'Contagem');
  if (select count(*) from listing_stock) <> 3
    or (select count(*) from listing_stock where listing_stock.sku='INV' and available=7) <> 2
    or not exists (select from listing_stock where channel='ML' and price=29.90 and status='active' and title='Caneca ML')
    or not exists (select from listing_stock where channel='Shopee' and price=39.90 and status='paused')
    or not exists (select from listing_stock where external_variation_id='V2' and listing_stock.sku is null and available is null)
    or not exists (select from inventory_adjustments where reason='Contagem')
  then raise exception 'Incorrect listing metadata, availability, visibility or adjustment history'; end if;
end $$;

reset role;
update organization_members set role='viewer' where user_id=md5('inv-user')::uuid;
set local role authenticated;
do $$
begin
  if (select count(*) from listing_stock) <> 3 then raise exception 'Viewer lost read access'; end if;
  insert into listing_mappings values
    (md5('inv-org')::uuid,'Shopee',md5('shopee')::uuid,'42','V2',md5('inv-var')::uuid);
  raise exception 'Viewer created a mapping';
exception when insufficient_privilege then null;
end $$;
-- Viewers cannot delete, even on a visible mapping.
delete from listing_mappings where channel='ML';
do $$
begin
  if (select count(*) from listing_mappings) <> 2 then
    raise exception 'Viewer removed a mapping';
  end if;
end $$;

reset role;
update organization_members set role='member' where user_id=md5('inv-user')::uuid;
insert into listing_mappings values
  (md5('other-org')::uuid,'ML',md5('other')::uuid,'42','V1',md5('other-var')::uuid);
set local role authenticated;
do $$
declare affected integer;
begin
  delete from listing_mappings where organization_id=md5('other-org')::uuid;
  get diagnostics affected = row_count;
  if affected <> 0 then raise exception 'Member removed a cross-tenant mapping'; end if;
  delete from listing_mappings where organization_id=md5('inv-org')::uuid and channel='ML'
    and account_id=md5('ml')::uuid and external_listing_id='42' and external_variation_id='V1';
  get diagnostics affected = row_count;
  if affected <> 1
    or not exists (select from listing_stock where channel='ML' and sku is null and available is null)
    or not exists (select from listing_stock where channel='Shopee' and sku='INV' and available=7)
    or (select sum(available) from stock_balances) is distinct from 7::bigint
    or (select count(*) from stock_movements) <> 3
  then raise exception 'Unlink affected another mapping or central stock'; end if;
end $$;
reset role;
do $$
begin
  if not exists (select from listing_mappings where organization_id=md5('other-org')::uuid) then
    raise exception 'Missing other tenant mapping';
  end if;
end $$;
rollback;
