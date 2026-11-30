create table public.marketplace_reviews(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  channel text not null,account_id uuid not null,kind text not null check(kind in('order','shipment','return')),
  external_id text not null check(btrim(external_id)<>''),provider_status text not null check(btrim(provider_status)<>''),
  occurred_at timestamptz not null,payload jsonb not null check(jsonb_typeof(payload)='object'),
  status text not null default 'open' check(status in('open','resolved')),
  created_at timestamptz not null default clock_timestamp(),
  foreign key(organization_id,channel,account_id) references public.marketplace_accounts(organization_id,channel,id) on delete cascade,
  unique(organization_id,channel,account_id,kind,external_id,provider_status,occurred_at)
);
create index marketplace_reviews_open_idx on public.marketplace_reviews(organization_id,created_at desc) where status='open';
alter table public.marketplace_reviews enable row level security;
revoke all on public.marketplace_reviews from public,anon,authenticated,service_role;
grant select on public.marketplace_reviews to authenticated;
grant select,insert,update,delete on public.marketplace_reviews to service_role;
create policy tenant_read on public.marketplace_reviews for select to authenticated using
 (organization_id in(select organization_id from public.organization_members where user_id=(select auth.uid())));

create function public.record_marketplace_review(input jsonb) returns uuid
language plpgsql security definer set search_path='' as $$
declare result uuid;org uuid:=(input->>'organization_id')::uuid;
begin
 perform public.has_permission('orders','write',org);
 if not public.has_permission('orders','write',org) or jsonb_typeof(input)<>'object' or pg_column_size(input)>262144
  or input->>'kind' not in('order','shipment','return') or nullif(btrim(input->>'channel'),'') is null
  or nullif(btrim(input->>'external_id'),'') is null or nullif(btrim(input->>'provider_status'),'') is null
  or (input->>'occurred_at')::timestamptz is null then raise exception 'Revisão inválida' using errcode='22023';end if;
 insert into public.marketplace_reviews(organization_id,channel,account_id,kind,external_id,provider_status,occurred_at,payload)
 values(org,input->>'channel',(input->>'account_id')::uuid,input->>'kind',input->>'external_id',input->>'provider_status',
  (input->>'occurred_at')::timestamptz,coalesce(input->'payload','{}'::jsonb))
 on conflict(organization_id,channel,account_id,kind,external_id,provider_status,occurred_at)
 do update set payload=excluded.payload returning id into result;
 return result;
exception when invalid_text_representation or not_null_violation then
 raise exception 'Revisão inválida' using errcode='22023';
end$$;
revoke all on function public.record_marketplace_review(jsonb) from public,anon,authenticated;
grant execute on function public.record_marketplace_review(jsonb) to service_role;

alter table public.listing_commands drop constraint if exists listing_commands_kind_check;
alter table public.listing_commands add constraint listing_commands_kind_check check(kind in('price','status','edit','create'));

create or replace function pricing_private.required_listing_capabilities(item jsonb) returns text[]
language plpgsql immutable set search_path='' as $$
declare kind text:=item->>'kind';payload jsonb:=item->'payload';price numeric;
begin
 if jsonb_typeof(item)<>'object' or item-array['channel','account_id','external_listing_id','external_variation_id','kind','payload','idempotency_key']<>'{}'
  or kind not in('price','status','edit','create') or jsonb_typeof(payload)<>'object' then
  raise exception 'Comando inválido' using errcode='22023';end if;
 if kind='create' then
  if item->>'channel'<>'Shopee' or nullif(btrim(payload->>'item_name'),'') is null
   or jsonb_typeof(payload->'category_id')<>'number' or (payload->>'category_id')::numeric<=0
   or (payload->>'category_id')::numeric<>trunc((payload->>'category_id')::numeric) then
   raise exception 'Criação inválida' using errcode='22023';end if;
  return array['listing.create'];
 elsif kind='price' then
  if payload-array['price_minor']<>'{}' or jsonb_typeof(payload->'price_minor')<>'number' then raise exception 'Preço inválido' using errcode='22023';end if;
  price:=(payload->>'price_minor')::numeric;if price<0 or price<>trunc(price) then raise exception 'Preço inválido' using errcode='22023';end if;
  return array['price.write'];
 elsif kind='status' then
  if payload-array['status']<>'{}' or jsonb_typeof(payload->'status')<>'string' or payload->>'status' not in('active','paused') then
   raise exception 'Status inválido' using errcode='22023';end if;return array['listing.edit'];
 end if;
 if payload-array['title','description','images','attributes','variations','price_minor','status']<>'{}'
  or jsonb_typeof(payload->'title')<>'string' or nullif(btrim(payload->>'title'),'') is null
  or jsonb_typeof(payload->'description')<>'string' or jsonb_typeof(payload->'images')<>'array'
  or jsonb_typeof(payload->'attributes')<>'object' or jsonb_typeof(payload->'variations')<>'array'
  or (payload?'price_minor' and jsonb_typeof(payload->'price_minor')<>'number') or jsonb_typeof(payload->'status')<>'string'
  or payload->>'status' not in('active','paused') then raise exception 'Edição inválida' using errcode='22023';end if;
 if payload?'price_minor' then price:=(payload->>'price_minor')::numeric;
  if price<0 or price<>trunc(price) then raise exception 'Edição inválida' using errcode='22023';end if;
  return array['listing.edit','price.write'];end if;return array['listing.edit'];
end$$;

create or replace function public.claim_listing_command(worker uuid,provider text)
returns setof public.listing_commands language sql security definer set search_path='' as $$
 with candidate as(
  select c.id from public.listing_commands c join public.marketplace_accounts a
   on(a.organization_id,a.channel,a.id)=(c.organization_id,c.channel,c.account_id)
  where ((c.status='queued' and c.available_at<=clock_timestamp())or(c.status='processing' and c.lease_expires_at<clock_timestamp()))
   and c.channel=provider and a.status='connected' and a.listing_write_enabled
   and a.capabilities?case c.kind when 'price' then 'price.write' when 'create' then 'listing.create' else 'listing.edit' end
   and(c.kind<>'edit' or not(c.payload?'price_minor') or a.capabilities?'price.write')
  order by c.available_at,c.created_at,c.id for update of c skip locked limit 1)
 update public.listing_commands c set status='processing',worker_id=worker,attempt=c.attempt+1,
  lease_expires_at=clock_timestamp()+interval '10 minutes' from candidate where c.id=candidate.id returning c.*
$$;

create or replace function public.preview_listing_bulk_command(org_id uuid,commands jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare affected integer;item jsonb;needed text;required_capabilities text[];token uuid:=gen_random_uuid();
 expiry timestamptz:=clock_timestamp()+interval '15 minutes';hash text;
begin
 if jsonb_typeof(commands)<>'array' then raise exception 'Lote inválido' using errcode='22023';end if;
 affected:=jsonb_array_length(commands);if affected<1 or affected>500 then raise exception 'Lote deve conter de 1 a 500 anúncios' using errcode='22023';end if;
 needed:=case when affected>1 then 'bulk_write' else 'write' end;if not public.has_permission('listings',needed,org_id) then raise exception 'Sem permissão' using errcode='42501';end if;
 for item in select value from jsonb_array_elements(commands)loop
  required_capabilities:=pricing_private.required_listing_capabilities(item);
  if not exists(select from public.marketplace_accounts a where(a.organization_id,a.channel,a.id)=
   (org_id,item->>'channel',(item->>'account_id')::uuid)and a.capabilities?&required_capabilities and a.listing_write_enabled
   and((item->>'kind'='create')or exists(select from public.listing_variations v where
    (v.organization_id,v.channel,v.account_id,v.external_listing_id,v.external_variation_id)=
    (org_id,item->>'channel',(item->>'account_id')::uuid,item->>'external_listing_id',item->>'external_variation_id'))))then
   raise exception 'Anúncio inexistente ou capacidade indisponível' using errcode='42501';end if;
 end loop;
 hash:=md5(token::text||org_id::text||commands::text||expiry::text);
 insert into public.listing_command_previews(token,organization_id,actor_id,payload,preview_hash,expires_at)
 values(token,org_id,auth.uid(),commands,hash,expiry);
 return jsonb_build_object('token',token,'hash',hash,'expires_at',expiry,'affected',affected);
exception when invalid_text_representation then raise exception 'Comando inválido' using errcode='22023';end$$;

create or replace function public.apply_listing_bulk_command(org_id uuid,preview_token uuid,preview_hash text) returns jsonb
language plpgsql security definer set search_path='' as $$
declare preview public.listing_command_previews;item jsonb;command_id uuid;affected integer;needed text;index integer:=0;
 required_capabilities text[];account public.marketplace_accounts;
begin
 select*into preview from public.listing_command_previews p where p.token=preview_token and p.organization_id=org_id for update;
 if preview.token is null or preview.actor_id is distinct from auth.uid() or preview.preview_hash is distinct from preview_hash
  or preview.applied_at is not null or preview.expires_at<=clock_timestamp()then raise exception 'Prévia inválida, expirada ou já aplicada' using errcode='22023';end if;
 affected:=jsonb_array_length(preview.payload);needed:=case when affected>1 then 'bulk_write' else 'write' end;
 if not public.has_permission('listings',needed,org_id)then raise exception 'Sem permissão' using errcode='42501';end if;
 for item in select value from jsonb_array_elements(preview.payload)loop
  required_capabilities:=pricing_private.required_listing_capabilities(item);
  select a.*into account from public.marketplace_accounts a where(a.organization_id,a.channel,a.id)=
   (org_id,item->>'channel',(item->>'account_id')::uuid)for update;
  if account.id is null or not account.listing_write_enabled or not(account.capabilities?&required_capabilities)
   or(item->>'kind'<>'create' and not exists(select from public.listing_variations v where
    (v.organization_id,v.channel,v.account_id,v.external_listing_id,v.external_variation_id)=
    (org_id,item->>'channel',(item->>'account_id')::uuid,item->>'external_listing_id',item->>'external_variation_id')))then
   raise exception 'Capacidade de anúncio revogada' using errcode='42501';end if;
  index:=index+1;
  insert into public.listing_commands(organization_id,channel,account_id,external_listing_id,external_variation_id,kind,payload,idempotency_key,requested_by,status)
  values(org_id,item->>'channel',(item->>'account_id')::uuid,item->>'external_listing_id',item->>'external_variation_id',item->>'kind',item->'payload',
   coalesce(nullif(btrim(item->>'idempotency_key'),''),preview.token::text||':'||index),auth.uid(),'draft')returning id into command_id;
  update public.listing_commands set status='previewed'where id=command_id;
  if account.status='connected'and account.listing_write_enabled then update public.listing_commands set status='queued',available_at=clock_timestamp()where id=command_id;end if;
 end loop;
 update public.listing_command_previews set applied_at=clock_timestamp()where token=preview_token;
 return jsonb_build_object('affected',affected,'applied_at',clock_timestamp());
end$$;
