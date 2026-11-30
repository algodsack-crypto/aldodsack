begin;
create extension if not exists pgtap with schema extensions;
set local search_path=public,extensions;
select plan(9);

create schema if not exists vault;
create table vault.decrypted_secrets(id uuid primary key default gen_random_uuid(),name text unique not null,decrypted_secret text not null);
create function vault.create_secret(p_secret text,p_name text,p_description text) returns uuid language plpgsql as $$
declare created uuid;begin insert into vault.decrypted_secrets(name,decrypted_secret)values(p_name,p_secret)returning id into created;return created;end$$;
create function vault.update_secret(p_secret_id uuid,p_secret text) returns void language sql as $$
update vault.decrypted_secrets set decrypted_secret=p_secret where id=p_secret_id
$$;

insert into vault.decrypted_secrets(name,decrypted_secret)values('project_url','https://project.supabase.co');
insert into auth.users(id)values(md5('provider-owner')::uuid),(md5('provider-member')::uuid);
insert into organizations(id,name)values(md5('provider-org')::uuid,'Provider test');
insert into organization_members(organization_id,user_id,role)values
  (md5('provider-org')::uuid,md5('provider-owner')::uuid,'owner'),
  (md5('provider-org')::uuid,md5('provider-member')::uuid,'member');

select has_function('public','set_shopee_provider_approval',array['uuid','boolean'],'Shopee approval RPC exists');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('provider-owner')::text,true);
select lives_ok($$select configure_provider_credentials(md5('provider-org')::uuid,'Shopee','12345','partner-secret',true)$$,
  'owner stores Shopee credentials');
reset role;
select is((select approved from integration_provider_configurations where organization_id=md5('provider-org')::uuid and channel='Shopee'),false,
  'new credentials always reset approval');
set local role authenticated;
select lives_ok($$select set_shopee_provider_approval(md5('provider-org')::uuid,true)$$,'owner confirms official approval separately');
reset role;
select is((select approved from integration_provider_configurations where organization_id=md5('provider-org')::uuid and channel='Shopee'),true,
  'registry approval is updated');
select is((select (decrypted_secret::jsonb->>'approved')::boolean from vault.decrypted_secrets
  where name='provider_'||replace(md5('provider-org')::uuid::text,'-','_')||'_shopee'),true,'Vault approval is updated');
set local role authenticated;
select lives_ok($$select configure_provider_credentials(md5('provider-org')::uuid,'Shopee','67890','replacement-secret',true)$$,
  'owner can replace Shopee credentials');
reset role;
select is((select jsonb_build_array(decrypted_secret::jsonb->>'partnerId',decrypted_secret::jsonb->>'approved') from vault.decrypted_secrets
  where name='provider_'||replace(md5('provider-org')::uuid::text,'-','_')||'_shopee'),jsonb_build_array('67890','false'),
  'credential replacement stores the new application and revokes prior approval');
set local role authenticated;
select set_config('request.jwt.claim.sub',md5('provider-member')::text,true);
select throws_ok($$select set_shopee_provider_approval(md5('provider-org')::uuid,true)$$,'42501','Permissão insuficiente',
  'non-owner cannot approve Shopee application');
select * from finish();
rollback;
