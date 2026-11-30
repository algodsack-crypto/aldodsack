create type public.organization_role as enum ('owner', 'member', 'viewer');

create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> '')
);

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null check (btrim(display_name) <> '')
);

create table public.organization_members (
  organization_id uuid not null references public.organizations (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  role public.organization_role not null,
  primary key (organization_id, user_id)
);

create index organization_members_user_id_idx on public.organization_members (user_id);

create table public.products (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  unique (organization_id, id)
);

create table public.variations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  product_id uuid not null,
  sku text not null check (sku <> '' and sku = btrim(sku)),
  unique (organization_id, id),
  unique (organization_id, sku),
  foreign key (organization_id, product_id) references public.products (organization_id, id)
);

create index variations_organization_product_idx on public.variations (organization_id, product_id);

create table public.warehouses (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text not null check (btrim(name) <> ''),
  unique (organization_id, id)
);

alter table public.organizations enable row level security;
alter table public.profiles enable row level security;
alter table public.organization_members enable row level security;
alter table public.products enable row level security;
alter table public.variations enable row level security;
alter table public.warehouses enable row level security;

-- Normalize legacy Supabase default grants before granting the API privileges we use.
revoke all on public.organizations, public.profiles, public.organization_members,
  public.products, public.variations, public.warehouses
  from public, anon, authenticated, service_role;

grant select on public.organizations, public.profiles, public.organization_members,
  public.products, public.variations, public.warehouses to authenticated;
grant update (display_name) on public.profiles to authenticated;
grant insert, delete on public.products, public.variations, public.warehouses to authenticated;
grant update (name) on public.products, public.warehouses to authenticated;
grant update (product_id, sku) on public.variations to authenticated;

-- The trusted server provisions organizations, profiles and memberships.
grant select, insert, update, delete on public.organizations, public.profiles,
  public.organization_members, public.products, public.variations, public.warehouses to service_role;

create policy "Profiles readable by their users"
on public.profiles for select to authenticated
using (id = (select auth.uid()));

create policy "Profiles updatable by their users"
on public.profiles for update to authenticated
using (id = (select auth.uid()))
with check (id = (select auth.uid()));

-- The membership lookup is already filtered by this policy for the caller.
create policy "Memberships readable by their users"
on public.organization_members for select to authenticated
using (user_id = (select auth.uid()));

create policy "Organizations readable by their members"
on public.organizations for select to authenticated
using (id in (select membership.organization_id from public.organization_members as membership));

create policy "products readable by organization members"
on public.products for select to authenticated
using (
  organization_id in (select membership.organization_id from public.organization_members as membership)
);

create policy "products insertable by organization writers"
on public.products for insert to authenticated
with check (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
);

create policy "products updatable by organization writers"
on public.products for update to authenticated
using (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
)
with check (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
);

create policy "products deletable by organization writers"
on public.products for delete to authenticated
using (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
);

create policy "variations readable by organization members"
on public.variations for select to authenticated
using (
  organization_id in (select membership.organization_id from public.organization_members as membership)
);

create policy "variations insertable by organization writers"
on public.variations for insert to authenticated
with check (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
);

create policy "variations updatable by organization writers"
on public.variations for update to authenticated
using (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
)
with check (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
);

create policy "variations deletable by organization writers"
on public.variations for delete to authenticated
using (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
);

create policy "warehouses readable by organization members"
on public.warehouses for select to authenticated
using (
  organization_id in (select membership.organization_id from public.organization_members as membership)
);

create policy "warehouses insertable by organization writers"
on public.warehouses for insert to authenticated
with check (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
);

create policy "warehouses updatable by organization writers"
on public.warehouses for update to authenticated
using (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
)
with check (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
);

create policy "warehouses deletable by organization writers"
on public.warehouses for delete to authenticated
using (
  organization_id in (
    select membership.organization_id
    from public.organization_members as membership
    where membership.role in ('owner', 'member')
  )
);
