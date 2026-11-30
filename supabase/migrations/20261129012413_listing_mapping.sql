create table public.marketplace_accounts (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  channel text not null check (channel in ('ML', 'Shopee')),
  id uuid not null default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  primary key (organization_id, channel, id)
);

create table public.listings (
  organization_id uuid not null,
  channel text not null,
  account_id uuid not null,
  external_listing_id text not null check (btrim(external_listing_id) <> ''),
  title text not null check (btrim(title) <> ''),
  price numeric(14,2) not null check (price >= 0 and price <> 'NaN'::numeric),
  status text not null check (btrim(status) <> ''),
  primary key (organization_id, channel, account_id, external_listing_id),
  foreign key (organization_id, channel, account_id)
    references public.marketplace_accounts on delete cascade
);

create table public.listing_variations (
  organization_id uuid not null,
  channel text not null,
  account_id uuid not null,
  external_listing_id text not null,
  external_variation_id text not null,
  primary key (organization_id, channel, account_id, external_listing_id, external_variation_id),
  foreign key (organization_id, channel, account_id, external_listing_id)
    references public.listings on delete cascade
);

create table public.listing_mappings (
  organization_id uuid not null,
  channel text not null,
  account_id uuid not null,
  external_listing_id text not null,
  external_variation_id text not null,
  variation_id uuid not null,
  primary key (organization_id, channel, account_id, external_listing_id, external_variation_id),
  foreign key (organization_id, channel, account_id, external_listing_id, external_variation_id)
    references public.listing_variations on delete cascade,
  foreign key (organization_id, variation_id) references public.variations (organization_id, id)
);

create index listing_mappings_internal_variation_idx
  on public.listing_mappings (organization_id, variation_id);

do $$
declare rel text;
begin
  foreach rel in array array['marketplace_accounts','listings','listing_variations','listing_mappings'] loop
    execute format('alter table public.%I enable row level security', rel);
    execute format('revoke all on public.%I from public, anon, authenticated, service_role', rel);
    execute format('grant select on public.%I to authenticated', rel);
    execute format('grant select, insert, update, delete on public.%I to service_role', rel);
    execute format('create policy organization_read on public.%I for select to authenticated using
      (organization_id in (select m.organization_id from public.organization_members m))', rel);
  end loop;
end $$;

grant insert on public.listing_mappings to authenticated;
create policy organization_link on public.listing_mappings for insert to authenticated
  with check (organization_id in (
    select m.organization_id from public.organization_members m where m.role in ('owner', 'member')
  ));

-- The caller's RLS applies to every input, including the stock ledger.
create view public.listing_stock with (security_invoker = true) as
select l.*, a.name as account_name, v.external_variation_id, m.variation_id, i.sku,
  case when m.variation_id is not null then coalesce(b.available, 0) end as available
from public.listings l
left join public.listing_variations v using (organization_id, channel, account_id, external_listing_id)
left join public.listing_mappings m using
  (organization_id, channel, account_id, external_listing_id, external_variation_id)
join public.marketplace_accounts a on (a.organization_id, a.channel, a.id) = (l.organization_id, l.channel, l.account_id)
left join public.variations i on (i.organization_id, i.id) = (l.organization_id, m.variation_id)
left join lateral (
  select sum(s.available) as available from public.stock_balances s
  where (s.organization_id, s.variation_id) = (i.organization_id, i.id)
) b on true;

revoke all on public.listing_stock from public, anon, authenticated, service_role;
grant select on public.listing_stock to authenticated;
