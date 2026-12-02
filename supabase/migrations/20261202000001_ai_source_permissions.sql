-- NULL identifies pre-upgrade history: its sources and assistant provenance
-- were not attested. Preserve those rows but fail closed for API access.
alter table public.ai_conversations
  add column source_permissions text[],
  add column shared boolean not null default false;
alter table public.ai_conversations alter column source_permissions set default '{}';
alter table public.ai_messages alter column role set default 'user';

alter table public.ai_messages drop constraint ai_messages_organization_id_conversation_id_fkey,
  add foreign key (organization_id,conversation_id) references public.ai_conversations(organization_id,id) on delete cascade;
alter table public.ai_action_proposals drop constraint ai_action_proposals_organization_id_conversation_id_fkey,
  add foreign key (organization_id,conversation_id) references public.ai_conversations(organization_id,id) on delete cascade;
alter table public.ai_action_executions drop constraint ai_action_executions_organization_id_proposal_id_fkey,
  add foreign key (organization_id,proposal_id) references public.ai_action_proposals(organization_id,id) on delete cascade;
alter table public.ai_action_proposals drop constraint ai_action_proposals_status_check,
  add check (status in ('proposed','confirmed','denied','expired','stale','running','succeeded','failed'));

-- Invoker rights: direct callers can inspect only memberships visible through
-- existing RLS. The trusted lifecycle functions evaluate the same matrix for their actor.
create function ai_private.has_scope(org uuid, actor uuid, permissions text[]) returns boolean
language sql stable set search_path='' as $$
  select permissions is not null and exists (
    select from public.organization_members m where m.organization_id=org and m.user_id=actor
      and not exists (
        select from unnest(permissions) s(permission)
        where s.permission is null or s.permission !~ '^[a-z][a-z0-9_]{0,63}\.[a-z][a-z0-9_]{0,63}$'
          or not exists (select from public.role_permissions p where p.role=m.business_role
            and p.module in ('*',split_part(s.permission,'.',1))
            and p.action in ('*',split_part(s.permission,'.',2)))))
$$;
grant usage on schema ai_private to authenticated;
revoke all on function ai_private.has_scope(uuid,uuid,text[]) from public,anon,authenticated,service_role;
grant execute on function ai_private.has_scope(uuid,uuid,text[]) to authenticated;

drop policy tenant_read on public.ai_conversations;
create policy scoped_read on public.ai_conversations for select to authenticated using (
  (shared or created_by=(select auth.uid()))
  and ai_private.has_scope(organization_id,(select auth.uid()),source_permissions));
-- API callers may choose the initial scope, but cannot reduce it or share an
-- existing personal thread. Row-specific context stays with its original actor.
grant insert (shared,source_permissions) on public.ai_conversations to authenticated;
create policy initial_scope on public.ai_conversations as restrictive for insert to authenticated with check (
  ai_private.has_scope(organization_id,(select auth.uid()),source_permissions)
  and (not shared or (cardinality(source_permissions)>0 and not ('settings.profile'=any(source_permissions)))));
create policy owner_update on public.ai_conversations as restrictive for update to authenticated
using (created_by=(select auth.uid()) and ai_private.has_scope(organization_id,(select auth.uid()),source_permissions))
with check (created_by=(select auth.uid()) and ai_private.has_scope(organization_id,(select auth.uid()),source_permissions));

drop policy tenant_read on public.ai_messages;
create policy scoped_read on public.ai_messages for select to authenticated using (
  exists (select from public.ai_conversations c where c.id=conversation_id));
create policy user_origin on public.ai_messages as restrictive for insert to authenticated with check (
  role='user' and exists (select from public.ai_conversations c where c.id=conversation_id
    and c.organization_id=ai_messages.organization_id and c.created_by=(select auth.uid())));
drop policy tenant_read on public.ai_action_proposals;
create policy scoped_read on public.ai_action_proposals for select to authenticated using (
  exists (select from public.ai_conversations c where c.id=conversation_id));
drop policy tenant_read on public.ai_action_executions;
create policy scoped_read on public.ai_action_executions for select to authenticated using (
  exists (select from public.ai_action_proposals p where p.id=proposal_id));
create policy ai_source_scope on public.organization_audit_log as restrictive for select to authenticated using (
  action not like 'ai.%' or exists (select from public.ai_conversations c where
    c.organization_id=organization_audit_log.organization_id and c.id::text=details->>'conversation_id'));

-- Serialize scope additions on the parent before publishing any derived data.
-- The union is monotonic, so even old titles or follow-up text cannot leak context.
create function ai_private.restrict_thread(org uuid,chat uuid,actor uuid,permissions text[],owner_only boolean)
returns void language plpgsql set search_path='' as $$
declare c public.ai_conversations; combined text[];
begin
  select * into c from public.ai_conversations where organization_id=org and id=chat and created_by=actor for update;
  if not found or c.source_permissions is null or permissions is null or owner_only is null then
    raise exception 'Unclassified or inaccessible AI context' using errcode='42501';
  end if;
  select array(select distinct p from unnest(c.source_permissions || permissions) p order by p) into combined;
  if not ai_private.has_scope(org,actor,combined) then
    raise exception 'Source access denied' using errcode='42501';
  end if;
  update public.ai_conversations set source_permissions=combined,
    shared=c.shared and not owner_only and not ('settings.profile'=any(combined)) where id=c.id;
end $$;

create function public.ai_append_assistant_message(org uuid,chat uuid,actor uuid,body text,
  source_permissions text[],owner_only boolean default true) returns uuid
language plpgsql security definer set search_path='' as $$
declare message_id uuid;
begin
  if cardinality(source_permissions)=0 and owner_only is not true then
    raise exception 'Shared assistant content requires source permissions' using errcode='22023';
  end if;
  perform ai_private.restrict_thread(org,chat,actor,source_permissions,owner_only);
  insert into public.ai_messages(organization_id,conversation_id,created_by,role,content)
    values(org,chat,actor,'assistant',body) returning id into message_id;
  return message_id;
end $$;

create function ai_private.can_write(org uuid,actor uuid,permission text,params jsonb) returns boolean
language plpgsql set search_path='' as $$
declare member_role public.business_role;
begin
  select m.business_role into member_role from public.organization_members m
    where m.organization_id=org and m.user_id=actor for share;
  return coalesce(member_role<>'viewer',false)
    and split_part(permission,'.',2) not in ('read','export','*')
    and (split_part(permission,'.',2)<>'profile' or
      (permission='settings.profile' and params->>'target_user_id' is not distinct from actor::text
        and params - array['target_user_id','display_name']='{}'::jsonb
        and jsonb_typeof(params->'display_name') is not distinct from 'string' and btrim(params->>'display_name')<>''))
    and ai_private.has_scope(org,actor,array[permission]);
end $$;

-- Consent must still cover the full conversation scope, including other sources
-- which contributed to the preview. Lock the parent against concurrent scope additions.
create function ai_private.can_dispatch(p public.ai_action_proposals) returns boolean
language plpgsql set search_path='' as $$
declare permissions text[];
begin
  select c.source_permissions into permissions from public.ai_conversations c
    where c.id=p.conversation_id and c.organization_id=p.organization_id and c.created_by=p.actor_id for share;
  return ai_private.can_write(p.organization_id,p.actor_id,p.required_permission,p.parameters)
    and ai_private.has_scope(p.organization_id,p.actor_id,permissions);
end $$;

drop function public.ai_propose_action(uuid,uuid,uuid,text,text,text,jsonb,jsonb,text,uuid,timestamptz,boolean);
create function public.ai_propose_action(org uuid,chat uuid,actor uuid,model_name text,tool_name text,permission_name text,
  params jsonb,action_preview jsonb,source_digest text,operation_key uuid,deadline timestamptz,reinforced boolean,
  source_permissions text[] default '{}',owner_only boolean default true)
returns uuid language plpgsql security definer set search_path='' as $$
declare digest text; p public.ai_action_proposals;
begin
  if source_permissions is null then raise exception 'Source permissions required' using errcode='22023'; end if;
  if ai_private.can_write(org,actor,permission_name,params) is not true then
    raise exception 'Action not authorized' using errcode='42501';
  end if;
  perform ai_private.restrict_thread(org,chat,actor,source_permissions || array[permission_name],owner_only);
  digest:=encode(sha256(convert_to(jsonb_build_array(org,chat,actor,model_name,tool_name,permission_name,params,
    action_preview,source_digest,operation_key,extract(epoch from deadline),reinforced,source_permissions,owner_only)::text,'UTF8')),'hex');
  select * into p from public.ai_action_proposals where organization_id=org and idempotency_key=operation_key;
  if not found then
    insert into public.ai_action_proposals(organization_id,conversation_id,actor_id,model,tool,required_permission,parameters,
      preview,source_hash,proposal_hash,idempotency_key,expires_at,reinforced)
      values(org,chat,actor,model_name,tool_name,permission_name,params,action_preview,source_digest,digest,operation_key,deadline,reinforced)
      on conflict (organization_id,idempotency_key) do nothing returning * into p;
    if found then
      perform ai_private.audit(p);
      return p.id;
    end if;
    select * into strict p from public.ai_action_proposals where organization_id=org and idempotency_key=operation_key;
  end if;
  if p.proposal_hash<>digest then raise exception 'Conflicting idempotency key' using errcode='23505'; end if;
  return p.id;
end $$;

create or replace function public.ai_confirm_action(proposal uuid,exact_hash text,reinforce boolean default false)
returns text language plpgsql security definer set search_path='' as $$
declare p public.ai_action_proposals; decision_at timestamptz;
begin
  select * into p from public.ai_action_proposals where id=proposal and actor_id=auth.uid() for update;
  if not found then raise exception 'Action not authorized' using errcode='42501'; end if;
  if ai_private.can_dispatch(p) is not true then raise exception 'Action not authorized' using errcode='42501'; end if;
  if p.status<>'proposed' then raise exception 'Proposal is not pending' using errcode='55000'; end if;
  if p.proposal_hash is distinct from exact_hash or (p.reinforced and reinforce is not true) then
    raise exception 'Exact confirmation required' using errcode='22023';
  end if;
  decision_at:=clock_timestamp();
  if p.expires_at<=decision_at then p.status:='expired';
  else p.status:='confirmed'; p.confirmed_at:=decision_at;
  end if;
  update public.ai_action_proposals set status=p.status,confirmed_at=p.confirmed_at where id=p.id;
  perform ai_private.audit(p);
  return p.status;
end $$;

-- The trusted executor must resolve the live source under its operation's
-- concurrency guard. Only 'running' authorizes dispatch, using idempotency_key.
create or replace function public.ai_claim_action(proposal uuid,current_source_hash text) returns text
language plpgsql security definer set search_path='' as $$
declare p public.ai_action_proposals;
begin
  select * into strict p from public.ai_action_proposals where id=proposal for update;
  if p.status<>'confirmed' then raise exception 'No available confirmation' using errcode='55000'; end if;
  if ai_private.can_dispatch(p) is not true then p.status:='denied';
  elsif p.expires_at<=clock_timestamp() then p.status:='expired';
  elsif p.source_hash is distinct from current_source_hash then p.status:='stale';
  else
    p.status:='running';
    insert into public.ai_action_executions(proposal_id,organization_id) values(p.id,p.organization_id);
  end if;
  update public.ai_action_proposals set status=p.status where id=p.id;
  perform ai_private.audit(p,case when p.status='denied' then '{"error_code":"permission_revoked"}'::jsonb else '{}'::jsonb end);
  return p.status;
end $$;

drop function ai_private.require_writer(uuid,uuid,text);
revoke all on function ai_private.restrict_thread(uuid,uuid,uuid,text[],boolean),
  ai_private.can_write(uuid,uuid,text,jsonb),ai_private.can_dispatch(public.ai_action_proposals),
  public.ai_propose_action(uuid,uuid,uuid,text,text,text,jsonb,jsonb,text,uuid,timestamptz,boolean,text[],boolean),
  public.ai_append_assistant_message(uuid,uuid,uuid,text,text[],boolean) from public,anon,authenticated,service_role;
grant execute on function public.ai_propose_action(uuid,uuid,uuid,text,text,text,jsonb,jsonb,text,uuid,timestamptz,boolean,text[],boolean),
  public.ai_append_assistant_message(uuid,uuid,uuid,text,text[],boolean) to service_role;
