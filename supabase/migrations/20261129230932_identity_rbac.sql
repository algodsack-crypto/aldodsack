create type public.business_role as enum ('administrator','manager','operator','viewer');

alter table public.organization_members add column business_role public.business_role;
update public.organization_members set business_role=case role
  when 'owner' then 'administrator'::public.business_role
  when 'member' then 'operator'::public.business_role
  else 'viewer'::public.business_role end;

create function public.sync_membership_roles() returns trigger
language plpgsql set search_path='' as $$
begin
  if tg_op='INSERT' then
    if new.business_role is null then
      new.business_role:=case new.role
        when 'owner' then 'administrator'::public.business_role
        when 'member' then 'operator'::public.business_role
        else 'viewer'::public.business_role end;
    else
      new.role:=case new.business_role
        when 'administrator' then 'owner'::public.organization_role
        when 'manager' then 'owner'::public.organization_role
        when 'operator' then 'member'::public.organization_role
        else 'viewer'::public.organization_role end;
    end if;
  elsif new.business_role is distinct from old.business_role then
    new.role:=case new.business_role
      when 'administrator' then 'owner'::public.organization_role
      when 'manager' then 'owner'::public.organization_role
      when 'operator' then 'member'::public.organization_role
      else 'viewer'::public.organization_role end;
  elsif new.role is distinct from old.role then
    new.business_role:=case new.role
      when 'owner' then 'administrator'::public.business_role
      when 'member' then 'operator'::public.business_role
      else 'viewer'::public.business_role end;
  end if;
  return new;
end $$;

create trigger sync_membership_roles_before_write
before insert or update of role,business_role on public.organization_members
for each row execute function public.sync_membership_roles();
alter table public.organization_members alter column business_role set not null;

create table public.role_permissions(
  role public.business_role not null,
  module text not null check(module=btrim(module) and module<>''),
  action text not null check(action=btrim(action) and action<>''),
  primary key(role,module,action)
);

insert into public.role_permissions(role,module,action) values
 ('administrator','*','*'),
 ('manager','dashboard','read'),('manager','catalog','read'),('manager','catalog','write'),('manager','catalog','bulk_write'),
 ('manager','inventory','read'),('manager','inventory','write'),('manager','inventory','bulk_write'),
 ('manager','mappings','read'),('manager','mappings','write'),('manager','mappings','bulk_write'),
 ('manager','orders','read'),('manager','orders','write'),('manager','orders','export'),
 ('manager','pricing','read'),('manager','pricing','write'),('manager','pricing','bulk_write'),
 ('manager','listings','read'),('manager','listings','write'),('manager','listings','bulk_write'),
 ('manager','reports','read'),('manager','reports','export'),
 ('manager','sync','read'),('manager','sync','retry'),('manager','sync','resolve'),
 ('manager','users','read'),('manager','users','manage_operator'),
 ('manager','integrations','read'),('manager','settings','read'),('manager','settings','write'),
 ('operator','dashboard','read'),('operator','catalog','read'),('operator','catalog','write'),
 ('operator','inventory','read'),('operator','inventory','write'),
 ('operator','mappings','read'),('operator','mappings','write'),
 ('operator','orders','read'),('operator','orders','write'),
 ('operator','pricing','read'),('operator','listings','read'),
 ('operator','reports','read'),('operator','sync','read'),('operator','sync','retry'),
 ('operator','settings','profile'),
 ('viewer','dashboard','read'),('viewer','catalog','read'),('viewer','inventory','read'),
 ('viewer','mappings','read'),('viewer','orders','read'),('viewer','pricing','read'),
 ('viewer','listings','read'),('viewer','reports','read'),('viewer','settings','profile');

create table public.organization_invitations(
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  email text not null check(email=lower(btrim(email)) and email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'),
  role public.business_role not null,
  invited_by uuid not null references auth.users(id),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now()+interval '7 days',
  accepted_at timestamptz,
  check(expires_at>created_at),
  unique(organization_id,email)
);

create table public.organization_audit_log(
  id bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  actor_id uuid not null references auth.users(id),
  action text not null check(action=btrim(action) and action<>''),
  target_user_id uuid references auth.users(id),
  details jsonb not null default '{}'::jsonb check(jsonb_typeof(details)='object'),
  created_at timestamptz not null default now()
);
create index organization_audit_log_org_created_idx on public.organization_audit_log(organization_id,created_at desc);
create index organization_invitations_org_created_idx on public.organization_invitations(organization_id,created_at desc);

alter table public.role_permissions enable row level security;
alter table public.organization_invitations enable row level security;
alter table public.organization_audit_log enable row level security;

revoke all on public.role_permissions,public.organization_invitations,public.organization_audit_log from public,anon,authenticated;
grant select on public.role_permissions to authenticated;
grant select on public.organization_invitations,public.organization_audit_log to authenticated;
grant select,insert,update,delete on public.role_permissions,public.organization_invitations,public.organization_audit_log to service_role;

create function public.has_permission(module_name text,action_name text,org_id uuid)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare member_role public.business_role;
begin
  if auth.uid() is null then raise exception using errcode='42501',message='Authentication required'; end if;
  select m.business_role into member_role from public.organization_members m
    where m.organization_id=org_id and m.user_id=auth.uid();
  if member_role is null then return false; end if;
  return exists(select 1 from public.role_permissions p where p.role=member_role
    and (p.module=module_name or p.module='*') and (p.action=action_name or p.action='*'));
end $$;

create function public.get_my_business_role(org_id uuid) returns public.business_role
language plpgsql stable security definer set search_path='' as $$
declare result public.business_role;
begin
  if auth.uid() is null then raise exception using errcode='42501',message='Authentication required'; end if;
  select m.business_role into result from public.organization_members m
    where m.organization_id=org_id and m.user_id=auth.uid();
  if result is null then raise exception using errcode='42501',message='Not authorized'; end if;
  return result;
end $$;

create function public.list_organization_members(org_id uuid)
returns table(user_id uuid,display_name text,role public.business_role)
language plpgsql stable security definer set search_path='' as $$
begin
  if not public.has_permission('users','read',org_id) and not public.has_permission('users','manage',org_id) then
    raise exception using errcode='42501',message='Not authorized';
  end if;
  return query select m.user_id,p.display_name,m.business_role from public.organization_members m
    join public.profiles p on p.id=m.user_id where m.organization_id=org_id order by p.display_name,m.user_id;
end $$;

create function public.update_organization_settings(org_id uuid,new_name text) returns void
language plpgsql security definer set search_path='' as $$
begin
  if not public.has_permission('settings','write',org_id) then raise exception using errcode='42501',message='Not authorized'; end if;
  if btrim(coalesce(new_name,''))='' then raise exception using errcode='22023',message='Invalid name'; end if;
  update public.organizations set name=btrim(new_name) where id=org_id;
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'organization.updated',jsonb_build_object('name',btrim(new_name)));
end $$;

create function public.invite_organization_member(org_id uuid,invite_email text,invite_role public.business_role)
returns uuid language plpgsql security definer set search_path='' as $$
declare invitation_id uuid; actor_role public.business_role;
begin
  actor_role:=public.get_my_business_role(org_id);
  if actor_role='manager' and invite_role not in ('operator','viewer') then
    raise exception using errcode='42501',message='Managers can invite operators and viewers only';
  end if;
  if actor_role<>'administrator' and not public.has_permission('users','manage_operator',org_id) then
    raise exception using errcode='42501',message='Not authorized';
  end if;
  if lower(btrim(coalesce(invite_email,''))) !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception using errcode='22023',message='Invalid email';
  end if;
  insert into public.organization_invitations(organization_id,email,role,invited_by)
    values(org_id,lower(btrim(invite_email)),invite_role,auth.uid())
    on conflict(organization_id,email) do update set role=excluded.role,invited_by=excluded.invited_by,
      created_at=now(),expires_at=now()+interval '7 days',accepted_at=null
    returning id into invitation_id;
  insert into public.organization_audit_log(organization_id,actor_id,action,details)
    values(org_id,auth.uid(),'member.invited',jsonb_build_object('email',lower(btrim(invite_email)),'role',invite_role));
  return invitation_id;
end $$;

create function public.accept_organization_invitation(invitation_id uuid) returns uuid
language plpgsql security definer set search_path='' as $$
declare invitation public.organization_invitations%rowtype; claimed_email text;
begin
  if auth.uid() is null then raise exception using errcode='42501',message='Authentication required'; end if;
  claimed_email:=lower(coalesce(nullif(current_setting('request.jwt.claim.email',true),''),
    nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'email',''));
  select * into invitation from public.organization_invitations i where i.id=invitation_id for update;
  if invitation.id is null or invitation.accepted_at is not null or invitation.expires_at<=now()
    or claimed_email='' or claimed_email<>invitation.email then
    raise exception using errcode='42501',message='Invitation is not valid for this user';
  end if;
  insert into public.organization_members(organization_id,user_id,role,business_role)
    values(invitation.organization_id,auth.uid(),
      case invitation.role when 'administrator' then 'owner'::public.organization_role when 'manager' then 'owner'::public.organization_role when 'operator' then 'member'::public.organization_role else 'viewer'::public.organization_role end,
      invitation.role) on conflict(organization_id,user_id) do nothing;
  update public.organization_invitations set accepted_at=now() where id=invitation.id;
  insert into public.organization_audit_log(organization_id,actor_id,action,target_user_id,details)
    values(invitation.organization_id,auth.uid(),'member.accepted',auth.uid(),jsonb_build_object('role',invitation.role));
  return invitation.organization_id;
end $$;

create function public.update_organization_member_role(org_id uuid,target_id uuid,new_role public.business_role) returns void
language plpgsql security definer set search_path='' as $$
declare actor_role public.business_role; target_role public.business_role;
begin
  actor_role:=public.get_my_business_role(org_id);
  select m.business_role into target_role from public.organization_members m where m.organization_id=org_id and m.user_id=target_id for update;
  if target_role is null or target_id=auth.uid() then raise exception using errcode='42501',message='Not authorized'; end if;
  if actor_role='manager' and (target_role not in ('operator','viewer') or new_role not in ('operator','viewer')) then
    raise exception using errcode='42501',message='Managers can manage operators and viewers only';
  end if;
  if actor_role<>'administrator' and actor_role<>'manager' then raise exception using errcode='42501',message='Not authorized'; end if;
  update public.organization_members set business_role=new_role where organization_id=org_id and user_id=target_id;
  insert into public.organization_audit_log(organization_id,actor_id,action,target_user_id,details)
    values(org_id,auth.uid(),'member.role_updated',target_id,jsonb_build_object('from',target_role,'to',new_role));
end $$;

create function public.remove_organization_member(org_id uuid,target_id uuid) returns void
language plpgsql security definer set search_path='' as $$
declare actor_role public.business_role; target_role public.business_role;
begin
  actor_role:=public.get_my_business_role(org_id);
  select m.business_role into target_role from public.organization_members m where m.organization_id=org_id and m.user_id=target_id for update;
  if target_role is null or target_id=auth.uid() then raise exception using errcode='42501',message='Not authorized'; end if;
  if actor_role='manager' and target_role not in ('operator','viewer') then raise exception using errcode='42501',message='Not authorized'; end if;
  if actor_role<>'administrator' and actor_role<>'manager' then raise exception using errcode='42501',message='Not authorized'; end if;
  delete from public.organization_members where organization_id=org_id and user_id=target_id;
  insert into public.organization_audit_log(organization_id,actor_id,action,target_user_id,details)
    values(org_id,auth.uid(),'member.removed',target_id,jsonb_build_object('role',target_role));
end $$;

create policy "role permissions readable" on public.role_permissions for select to authenticated using(true);
create policy "invitations manageable by authorized users" on public.organization_invitations for select to authenticated
using(public.has_permission('users','manage_operator',organization_id) or public.has_permission('users','manage',organization_id));
create policy "audit readable by authorized users" on public.organization_audit_log for select to authenticated
using(public.has_permission('users','read',organization_id) or public.has_permission('users','manage',organization_id));

do $$ declare fn text; begin
  foreach fn in array array[
    'public.has_permission(text,text,uuid)','public.get_my_business_role(uuid)','public.list_organization_members(uuid)',
    'public.update_organization_settings(uuid,text)','public.invite_organization_member(uuid,text,public.business_role)',
    'public.accept_organization_invitation(uuid)','public.update_organization_member_role(uuid,uuid,public.business_role)',
    'public.remove_organization_member(uuid,uuid)'
  ] loop execute format('revoke all on function %s from public,anon',fn); execute format('grant execute on function %s to authenticated',fn); end loop;
end $$;
revoke all on function public.sync_membership_roles() from public,anon,authenticated;

grant usage on sequence public.organization_audit_log_id_seq to service_role;
