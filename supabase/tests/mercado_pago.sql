begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(50);
\ir fixtures/inventory.psql
select has_schema('mp_private','private Mercado Pago schema exists');
select ok(not has_schema_privilege('authenticated','mp_private','usage'),'private schema is not exposed');
select has_table('mp_private','accounts','encrypted account store exists');
select has_table('mp_private','transactions','one-time OAuth transaction store exists');
select has_table('mp_private','webhook_events','sanitized webhook inbox exists');
select has_table('mp_private','order_links','explicit payment-order links exist');
select has_table('mp_private','payment_reviews','chargeback review inbox exists');
select has_table('mp_private','account_links','operational account links exist');
select has_table('mp_private','order_link_audit','link audit exists');
select has_function('mp_private','enforce_operational_order_link',array[]::text[],
  'future payment links are guarded without rewriting history');
select has_trigger('mp_private','order_links','enforce_operational_order_link_before_write',
  'operational guard applies to future order links');
select col_not_null('mp_private','accounts','cipher','encrypted grant is required');
select ok(not has_table_privilege('authenticated','mp_private.accounts','select'),'tokens cannot be selected by clients');
select has_function('mp_private','record_event',array['text','text','text','text','jsonb'],'verified inbox RPC exists');
select has_function('mp_private','disconnect_account',array['uuid','uuid','uuid'],'disconnect RPC exists');
select has_function('mp_private','resolve_order_link',array['uuid','uuid','text','text','uuid'],'scoped link resolver exists');
select has_function('mp_private','ensure_order_link',array['uuid','uuid','text','text','uuid'],'automatic order linker exists');
select has_function('public','configure_mercado_pago_account_link',array['uuid','uuid','text','uuid'],'authorized link RPC exists');
select has_function('public','get_mercado_pago_account_link',array['uuid','uuid'],'safe link reader exists');
select lives_ok($$insert into marketplace_accounts(organization_id,channel,id,name)
  values(md5('inv-org')::uuid,'MP',md5('mp-account')::uuid,'Pagamentos')$$,'MP account is supported');
select is((select payment_read_enabled from marketplace_accounts where channel='MP'),false,'payment capability starts disabled');
select is((select refund_read_enabled from marketplace_accounts where channel='MP'),false,'refund capability starts disabled');
select throws_ok($$select mp_private.record_event('111','event','payment','1','{}')$$,'P0002',null,'unknown seller is rejected');
select is((select count(*) from webhook_inbox where channel='MP'),0::bigint,'tenant mismatch records nothing');
insert into mp_private.accounts(org,account,seller,actor,cipher,expires_at)
  values(md5('inv-org')::uuid,md5('mp-account')::uuid,'987654321',md5('inv-user')::uuid,'sealed',now()+interval '1 hour');
update marketplace_accounts set status='connected' where organization_id=md5('inv-org')::uuid and channel='MP';
select is(mp_private.record_event('987654321','notification:request','payment','123456789',
  '{"action":"payment.updated","dataId":"123456789","notificationId":"42","type":"payment"}'),true,
  'verified event is persisted and queued');
select is(mp_private.record_event('987654321','notification:request','payment','123456789',
  '{"action":"payment.updated","dataId":"123456789","notificationId":"42","type":"payment"}'),false,
  'verified replay is idempotent');
select is((select count(*) from webhook_inbox where channel='MP'),1::bigint,'one inbox row exists');
select is((select count(*) from sync_jobs),1::bigint,'one worker job exists');
insert into marketplace_accounts(organization_id,channel,id,name)
  values(md5('inv-org')::uuid,'ML',md5('ml-account')::uuid,'Loja ML');
insert into marketplace_accounts(organization_id,channel,id,name)
  values(md5('inv-org')::uuid,'Shopee',md5('shopee-account')::uuid,'Loja Shopee');
insert into orders(id,organization_id,channel,external_order_id,status,marketplace_account_id)
  values(md5('mp-order')::uuid,md5('inv-org')::uuid,'ML','ORDER-42','confirmed',md5('ml-account')::uuid);
insert into orders(id,organization_id,channel,external_order_id,status,marketplace_account_id)
  values(md5('mp-order-manual')::uuid,md5('inv-org')::uuid,'ML','ORDER-43','confirmed',md5('ml-account')::uuid);
insert into orders(id,organization_id,channel,external_order_id,status,marketplace_account_id)
  values(md5('mp-order-unlinked')::uuid,md5('inv-org')::uuid,'Shopee','ORDER-44','confirmed',md5('shopee-account')::uuid);
insert into organizations values(md5('other-org')::uuid,'Outra organização');
insert into marketplace_accounts(organization_id,channel,id,name)
  values(md5('other-org')::uuid,'ML',md5('other-account')::uuid,'Conta externa');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('inv-user')::uuid::text,true);
select is(configure_mercado_pago_account_link(md5('inv-org')::uuid,md5('mp-account')::uuid,'ML',
  md5('ml-account')::uuid),true,'member configures an explicit MP to marketplace account link');
select is(configure_mercado_pago_account_link(md5('inv-org')::uuid,md5('mp-account')::uuid,'ML',
  md5('ml-account')::uuid),false,'same account link is idempotent');
select is((select marketplace_channel||':'||marketplace_account_id::text from get_mercado_pago_account_link(
  md5('inv-org')::uuid,md5('mp-account')::uuid)),'ML:'||md5('ml-account')::uuid::text,
  'safe reader returns the configured target');
select throws_ok($$select configure_mercado_pago_account_link(md5('inv-org')::uuid,md5('mp-account')::uuid,
  'ML',md5('other-account')::uuid)$$,'23503',null,'cross-tenant target is rejected');
reset role;
select is((select count(*) from mp_private.order_link_audit where action='configured'),1::bigint,
  'configuration is audited once');
select is((select channel||':'||external_order_id from mp_private.ensure_order_link(md5('inv-org')::uuid,
  md5('mp-account')::uuid,'ORDER-42','ML',md5('ml-account')::uuid)),'ML:ORDER-42',
  'order ingestion creates the exact order link automatically');
select is((select channel||':'||external_order_id from mp_private.ensure_order_link(md5('inv-org')::uuid,
  md5('mp-account')::uuid,'ORDER-42','ML',md5('ml-account')::uuid)),'ML:ORDER-42',
  'automatic order linking is idempotent');
select is((select count(*) from mp_private.order_links where external_reference='ORDER-42'),1::bigint,
  'automatic association creates one link');
select is((select count(*) from mp_private.order_link_audit where action='order_linked'),1::bigint,
  'automatic association is audited once');
select throws_ok($$select * from mp_private.ensure_order_link(md5('inv-org')::uuid,md5('mp-account')::uuid,
  'ORDER-42','Shopee',md5('ml-account')::uuid)$$,'23503','account_not_linked',
  'mismatched channel fails closed');
select throws_ok($$insert into mp_private.order_links(org,mp_account,external_reference,order_id,
  marketplace_channel,marketplace_account_id) values(md5('inv-org')::uuid,md5('mp-account')::uuid,'UNLINKED-REF',
  md5('mp-order-unlinked')::uuid,'Shopee',md5('shopee-account')::uuid)$$,'23503','account_not_linked',
  'direct writes cannot bypass the operational account mapping');
select lives_ok($$insert into mp_private.order_links(org,mp_account,external_reference,order_id,
  marketplace_channel,marketplace_account_id) values(md5('inv-org')::uuid,md5('mp-account')::uuid,'PAYMENT-REF',
  md5('mp-order-manual')::uuid,'ML',md5('ml-account')::uuid)$$,'explicit scoped order link is accepted');
select is((select channel||':'||external_order_id from mp_private.resolve_order_link(md5('inv-org')::uuid,
  md5('mp-account')::uuid,'PAYMENT-REF','ML',md5('ml-account')::uuid)),
  'ML:ORDER-43','exact link resolves its canonical order');
select is((select count(*) from mp_private.resolve_order_link(md5('inv-org')::uuid,md5('mp-account')::uuid,
  'PAYMENT-REF','ML',md5('other-account')::uuid)),0::bigint,'wrong marketplace account fails closed');
select is((select count(*) from mp_private.resolve_order_link(md5('inv-org')::uuid,md5('mp-account')::uuid,
  'PAYMENT-REF','Shopee',md5('ml-account')::uuid)),0::bigint,'wrong channel fails closed');
select lives_ok($$insert into mp_private.payment_reviews(org,mp_account,external_reference,external_payment_id,reason)
  values(md5('inv-org')::uuid,md5('mp-account')::uuid,'PAYMENT-REF','123456789','charged_back_without_refund')$$,
  'linked chargeback can be retained for review');
select is(mp_private.disconnect_account(md5('inv-org')::uuid,md5('mp-account')::uuid,md5('inv-user')::uuid),true,
  'disconnect succeeds and clears operational links');
select is((select count(*) from mp_private.account_links where org=md5('inv-org')::uuid),0::bigint,
  'disconnect removes the account link');
select is((select count(*) from mp_private.order_links where org=md5('inv-org')::uuid),0::bigint,
  'disconnect removes derived order links safely');
select is((select count(*) from mp_private.order_link_audit where action='disconnected'),1::bigint,
  'disconnect is audited');
select throws_ok($$select create_marketplace_account(md5('inv-org')::uuid,'invalid','x')$$,'22023',null,'invalid provider remains rejected');
select hasnt_column('public','marketplace_accounts','access_token','frontend schema contains no token');
select * from finish();
rollback;
