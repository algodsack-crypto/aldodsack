-- Fictional, repeatable demonstration data. No provider credentials, tokens or real personal data.
-- Fixed UUIDs make this file safe to run more than once in development/staging.
-- Any exception triggers transaction rollback for the whole seed; the caller must explicitly enable this session.

begin;

do $$
declare
  demo_org constant uuid := 'a1000000-0000-4000-8000-000000000001';
  demo_users constant uuid[] := array[
    'b1000000-0000-4000-8000-000000000001'::uuid,
    'b1000000-0000-4000-8000-000000000002'::uuid,
    'b1000000-0000-4000-8000-000000000003'::uuid,
    'b1000000-0000-4000-8000-000000000004'::uuid
  ];
  organization_exists boolean;
begin
  if current_setting('aldodsack.demo_seed',true) is distinct from 'enabled' then
    raise exception 'demo seed disabled: set aldodsack.demo_seed=enabled for this disposable session';
  end if;

  select exists(select from public.organizations where id=demo_org) into organization_exists;
  if not organization_exists then
    if exists(select from auth.users where id=any(demo_users))
      or exists(select from public.profiles where id=any(demo_users))
      or exists(select from public.organization_members where user_id=any(demo_users)) then
      raise exception 'demo seed identity collision: fixed user UUID already exists';
    end if;
    return;
  end if;

  if not exists(select from public.organizations
      where id=demo_org and name='Mercado Demonstração' and time_zone='America/Sao_Paulo')
    or (select count(*) from public.organization_audit_log where organization_id=demo_org
      and action='demo.seed.marker'
      and details='{"seed":"aldodsack-demo","version":1}'::jsonb)<>1
    or (select count(*) from auth.users where id=any(demo_users))<>4
    or (select count(*) from public.profiles where (id,display_name) in(
      ('b1000000-0000-4000-8000-000000000001','Admin Demo'),
      ('b1000000-0000-4000-8000-000000000002','Gerente Demo'),
      ('b1000000-0000-4000-8000-000000000003','Operador Demo'),
      ('b1000000-0000-4000-8000-000000000004','Consulta Demo')))<>4
    or (select count(*) from public.organization_members where organization_id=demo_org)<>4
    or (select count(*) from public.organization_members where organization_id=demo_org and
      (user_id,role,business_role) in(
        ('b1000000-0000-4000-8000-000000000001','owner','administrator'),
        ('b1000000-0000-4000-8000-000000000002','owner','manager'),
        ('b1000000-0000-4000-8000-000000000003','member','operator'),
        ('b1000000-0000-4000-8000-000000000004','viewer','viewer')))<>4 then
    raise exception 'demo seed identity collision: organization or user metadata is incompatible';
  end if;
end $$;

insert into auth.users(id) values
  ('b1000000-0000-4000-8000-000000000001'),
  ('b1000000-0000-4000-8000-000000000002'),
  ('b1000000-0000-4000-8000-000000000003'),
  ('b1000000-0000-4000-8000-000000000004')
on conflict(id) do nothing;

insert into public.organizations(id,name,time_zone) values
  ('a1000000-0000-4000-8000-000000000001','Mercado Demonstração','America/Sao_Paulo')
on conflict(id) do nothing;

insert into public.profiles(id,display_name) values
  ('b1000000-0000-4000-8000-000000000001','Admin Demo'),
  ('b1000000-0000-4000-8000-000000000002','Gerente Demo'),
  ('b1000000-0000-4000-8000-000000000003','Operador Demo'),
  ('b1000000-0000-4000-8000-000000000004','Consulta Demo')
on conflict(id) do nothing;

insert into public.organization_audit_log(organization_id,actor_id,action,details)
select 'a1000000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000001',
  'demo.seed.marker','{"seed":"aldodsack-demo","version":1}'::jsonb
where not exists(select from public.organization_audit_log
  where organization_id='a1000000-0000-4000-8000-000000000001' and action='demo.seed.marker');

insert into public.organization_members(organization_id,user_id,role,business_role) values
  ('a1000000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000001','owner','administrator'),
  ('a1000000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000002','owner','manager'),
  ('a1000000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000003','member','operator'),
  ('a1000000-0000-4000-8000-000000000001','b1000000-0000-4000-8000-000000000004','viewer','viewer')
on conflict(organization_id,user_id) do nothing;

insert into public.brands(organization_id,name) values
  ('a1000000-0000-4000-8000-000000000001','Marca Fictícia')
on conflict do nothing;
insert into public.categories(organization_id,name) values
  ('a1000000-0000-4000-8000-000000000001','Cozinha')
on conflict do nothing;
insert into public.suppliers(organization_id,name) values
  ('a1000000-0000-4000-8000-000000000001','Fornecedor Exemplo')
on conflict do nothing;

insert into public.products(id,organization_id,name,description,brand,category,supplier,lifecycle) values
  ('c1000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','Caneca Demo','Produto totalmente fictício para treinamento.','Marca Fictícia','Cozinha','Fornecedor Exemplo','active'),
  ('c1000000-0000-4000-8000-000000000002','a1000000-0000-4000-8000-000000000001','Kit Canecas Demo','Kit fictício composto por duas canecas.','Marca Fictícia','Cozinha','Fornecedor Exemplo','active')
on conflict(id) do nothing;

insert into public.variations(id,organization_id,product_id,sku,ean,attributes,weight_g,height_mm,width_mm,length_mm,cost_minor,minimum_stock,reorder_point,maximum_stock) values
  ('d1000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','c1000000-0000-4000-8000-000000000001','DEMO-CANECA-AZUL','7890000000001','{"cor":"Azul","capacidade":"300 ml"}',320,95,85,110,1200,5,10,100),
  ('d1000000-0000-4000-8000-000000000002','a1000000-0000-4000-8000-000000000001','c1000000-0000-4000-8000-000000000001','DEMO-CANECA-PRETA','7890000000002','{"cor":"Preta","capacidade":"300 ml"}',320,95,85,110,1250,5,10,100),
  ('d1000000-0000-4000-8000-000000000003','a1000000-0000-4000-8000-000000000001','c1000000-0000-4000-8000-000000000002','DEMO-KIT-CANECAS',null,'{"tipo":"Kit"}',640,100,180,230,2450,2,4,30)
on conflict(id) do nothing;

insert into public.kit_components(organization_id,kit_id,component_id,quantity) values
  ('a1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000003','d1000000-0000-4000-8000-000000000001',1),
  ('a1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000003','d1000000-0000-4000-8000-000000000002',1)
on conflict do nothing;

insert into public.warehouses(id,organization_id,name) values
  ('e1000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','Depósito Principal'),
  ('e1000000-0000-4000-8000-000000000002','a1000000-0000-4000-8000-000000000001','Loja Física')
on conflict(id) do nothing;
insert into public.warehouse_bins(organization_id,warehouse_id,code) values
  ('a1000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001','A-01-01'),
  ('a1000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001','A-01-02'),
  ('a1000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000002','VITRINE')
on conflict do nothing;
insert into public.sku_locations(organization_id,variation_id,warehouse_id,bin) values
  ('a1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001','A-01-01'),
  ('a1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000002','e1000000-0000-4000-8000-000000000001','A-01-02')
on conflict do nothing;

insert into public.stock_balances(organization_id,variation_id,warehouse_id,sellable_physical,reserved,damaged,incoming,in_transit,average_cost_minor) values
  ('a1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001',24,2,1,10,0,1200),
  ('a1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000002','e1000000-0000-4000-8000-000000000001',12,0,0,0,4,1250),
  ('a1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000002',3,0,0,0,0,1200)
on conflict(organization_id,variation_id,warehouse_id) do nothing;

insert into public.marketplace_accounts(organization_id,channel,id,name,status,listing_write_enabled,capabilities,payment_read_enabled,refund_read_enabled) values
  ('a1000000-0000-4000-8000-000000000001','ML','f1000000-0000-4000-8000-000000000001','Mercado Livre Demo','disconnected',false,'["catalog.read","orders.read","stock.read"]',false,false),
  ('a1000000-0000-4000-8000-000000000001','Shopee','f1000000-0000-4000-8000-000000000002','Shopee Demo — aprovação pendente','disconnected',false,'[]',false,false),
  ('a1000000-0000-4000-8000-000000000001','MP','f1000000-0000-4000-8000-000000000003','Mercado Pago Demo','disconnected',false,'[]',true,true)
on conflict(organization_id,channel,id) do nothing;

insert into public.listings(organization_id,channel,account_id,external_listing_id,title,price,status) values
  ('a1000000-0000-4000-8000-000000000001','ML','f1000000-0000-4000-8000-000000000001','MLB100000001','Caneca Azul Demo',29.90,'active'),
  ('a1000000-0000-4000-8000-000000000001','Shopee','f1000000-0000-4000-8000-000000000002','SP-DEMO-1001','Caneca Azul Demo',28.90,'paused')
on conflict do nothing;
insert into public.listing_variations(organization_id,channel,account_id,external_listing_id,external_variation_id,external_sku,barcode,attributes) values
  ('a1000000-0000-4000-8000-000000000001','ML','f1000000-0000-4000-8000-000000000001','MLB100000001','MLV-DEMO-AZUL','DEMO-CANECA-AZUL','7890000000001','{"cor":"Azul"}'),
  ('a1000000-0000-4000-8000-000000000001','Shopee','f1000000-0000-4000-8000-000000000002','SP-DEMO-1001','SPV-DEMO-AZUL','DEMO-CANECA-AZUL','7890000000001','{"cor":"Azul"}')
on conflict do nothing;
insert into public.listing_mappings(organization_id,channel,account_id,external_listing_id,external_variation_id,variation_id) values
  ('a1000000-0000-4000-8000-000000000001','ML','f1000000-0000-4000-8000-000000000001','MLB100000001','MLV-DEMO-AZUL','d1000000-0000-4000-8000-000000000001'),
  ('a1000000-0000-4000-8000-000000000001','Shopee','f1000000-0000-4000-8000-000000000002','SP-DEMO-1001','SPV-DEMO-AZUL','d1000000-0000-4000-8000-000000000001')
on conflict do nothing;

insert into public.price_settings(organization_id,variation_id,channel,account_id,currency,price_minor,minimum_price_minor,cost_minor,markup_bps,target_margin_bps,marketplace_fee_bps,payment_fee_bps,freight_minor,tax_minor,updated_by) values
  ('a1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','central','00000000-0000-0000-0000-000000000000','BRL',2790,2290,1200,5000,3000,0,0,0,0,'b1000000-0000-4000-8000-000000000002'),
  ('a1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','ML','f1000000-0000-4000-8000-000000000001','BRL',2990,2390,1200,5000,3000,1600,500,0,0,'b1000000-0000-4000-8000-000000000002'),
  ('a1000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','Shopee','f1000000-0000-4000-8000-000000000002','BRL',2890,2390,1200,5000,3000,1400,500,0,0,'b1000000-0000-4000-8000-000000000002')
on conflict(organization_id,variation_id,channel,account_id) do nothing;

insert into public.customers(id,organization_id,channel,external_customer_id,name,email,phone) values
  ('11000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','ML','CUSTOMER-DEMO-1','Cliente Fictício','cliente@example.invalid',null)
on conflict(id) do nothing;
insert into public.customer_addresses(id,organization_id,customer_id,label,line1,city,region,postal_code,country_code) values
  ('12000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','11000000-0000-4000-8000-000000000001','Entrega','Rua Exemplo, 100','Cidade Exemplo','SP','00000-000','BR')
on conflict(id) do nothing;

insert into public.orders(id,organization_id,channel,external_order_id,status,customer_id,marketplace_account_id,currency,subtotal_minor,discount_minor,fee_minor,freight_minor,tax_minor,total_minor,external_version,last_event_at,inventory_state,created_at,updated_at,sales_recognized_at) values
  ('13000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','ML','ORDER-DEMO-1001','delivered','11000000-0000-4000-8000-000000000001','f1000000-0000-4000-8000-000000000001','BRL',5980,0,900,1200,0,7180,4,'2026-11-20T15:00:00Z','captured','2026-11-20T12:00:00Z','2026-11-20T15:00:00Z','2026-11-20T12:10:00Z')
on conflict(id) do nothing;
insert into public.order_items(organization_id,order_id,variation_id,warehouse_id,quantity,sku_snapshot,title,unit_price_minor,discount_minor,fee_minor,freight_minor,tax_minor,total_minor,cost_snapshot_minor,currency) values
  ('a1000000-0000-4000-8000-000000000001','13000000-0000-4000-8000-000000000001','d1000000-0000-4000-8000-000000000001','e1000000-0000-4000-8000-000000000001',2,'DEMO-CANECA-AZUL','Caneca Azul Demo',2990,0,900,1200,0,7180,1200,'BRL')
on conflict(order_id,variation_id,warehouse_id) do nothing;
insert into public.order_payments(id,organization_id,order_id,provider,external_payment_id,status,amount_minor,refunded_minor,currency,external_version,occurred_at,captured_at) values
  ('14000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','13000000-0000-4000-8000-000000000001','mercado_pago','900000000001','captured',7180,0,'BRL',2,'2026-11-20T12:10:00Z','2026-11-20T12:10:00Z')
on conflict(id) do nothing;
insert into public.order_shipments(id,organization_id,order_id,external_shipment_id,status,carrier,tracking_code,external_version,occurred_at) values
  ('15000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','13000000-0000-4000-8000-000000000001','SHIP-DEMO-1001','delivered','Transportadora Demo','TRACK-DEMO-1001',2,'2026-11-22T16:00:00Z')
on conflict(id) do nothing;

insert into public.sync_jobs(id,organization_id,job_kind,status,channel,account_id,external_listing_id,external_variation_id,variation_id,source_version,desired_quantity,payload,idempotency_key,attempt,confirmed_at,provider_version,observed_quantity,retention_until) values
  ('16000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','reconcile','confirmed','ML','f1000000-0000-4000-8000-000000000001','MLB100000001','MLV-DEMO-AZUL','d1000000-0000-4000-8000-000000000001',1,25,'{"demo":true}','demo:sync:confirmed',1,'2026-11-20T16:00:00Z','demo-v1',25,'2027-02-18T16:00:00Z'),
  ('16000000-0000-4000-8000-000000000002','a1000000-0000-4000-8000-000000000001','stock_write','dead_letter','Shopee','f1000000-0000-4000-8000-000000000002','SP-DEMO-1001','SPV-DEMO-AZUL','d1000000-0000-4000-8000-000000000001',2,25,'{"demo":true,"external_gate":"partner_approval"}','demo:sync:dead-letter',5,null,null,null,'2027-11-20T16:00:00Z')
on conflict(id) do nothing;

insert into public.organization_notifications(id,organization_id,kind,title,message,severity,dedupe_key,created_at) values
  ('17000000-0000-4000-8000-000000000001','a1000000-0000-4000-8000-000000000001','integration','Ativação externa pendente','A conta Shopee fictícia aguarda aprovação e credenciais oficiais.','warning','demo-shopee-approval','2026-11-29T12:00:00Z')
on conflict(id) do nothing;

commit;
