create schema ai_private;
revoke all on schema ai_private from public, anon, authenticated, service_role;

create table public.ai_conversations (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default clock_timestamp(),
  title text not null check (length(btrim(title)) between 1 and 200),
  archived boolean not null default false,
  unique (organization_id, id)
);

create table public.ai_messages (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  conversation_id uuid not null,
  created_by uuid not null default auth.uid() references auth.users(id),
  created_at timestamptz not null default clock_timestamp(),
  role text not null check (role in ('user','assistant')),
  content text not null check (length(btrim(content)) between 1 and 100000),
  foreign key (organization_id, conversation_id) references public.ai_conversations(organization_id,id)
);
create index ai_messages_history_idx on public.ai_messages(organization_id,conversation_id,created_at,id);

create table public.ai_action_proposals (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null,
  conversation_id uuid not null,
  actor_id uuid not null references auth.users(id),
  model text not null check (model ~ '^[a-zA-Z0-9][a-zA-Z0-9._:/-]{0,127}$'),
  tool text not null check (tool ~ '^[a-z][a-z0-9_]{0,63}\.[a-z][a-z0-9_]{0,63}$'),
  required_permission text not null check (required_permission ~ '^[a-z][a-z0-9_]{0,63}\.[a-z][a-z0-9_]{0,63}$'),
  parameters jsonb not null check (jsonb_typeof(parameters)='object'),
  preview jsonb not null check (jsonb_typeof(preview)='object'),
  source_hash text not null check (source_hash ~ '^[a-f0-9]{64}$'),
  proposal_hash text not null check (proposal_hash ~ '^[a-f0-9]{64}$'),
  idempotency_key uuid not null,
  reinforced boolean not null,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null check (isfinite(expires_at) and expires_at > created_at),
  status text not null default 'proposed' check (status in
    ('proposed','confirmed','expired','stale','running','succeeded','failed')),
  confirmed_at timestamptz,
  check (status='expired' or (confirmed_at is null)=(status='proposed')),
  unique (organization_id,id),
  unique (organization_id,idempotency_key),
  foreign key (organization_id,conversation_id) references public.ai_conversations(organization_id,id)
);
create index ai_action_proposals_history_idx on public.ai_action_proposals(organization_id,conversation_id,created_at,id);

-- One durable dispatch receipt per proposal. The proposal supplies its immutable
-- actor, model, tool, parameters and downstream idempotency key.
create table public.ai_action_executions (
  proposal_id uuid primary key,
  organization_id uuid not null,
  started_at timestamptz not null default clock_timestamp(),
  finished_at timestamptz,
  affected_count integer check (affected_count >= 0),
  error_code text check (error_code in ('provider_error','verification_failed','partial_failure','internal_error')),
  check ((finished_at is null)=(affected_count is null) and (finished_at is not null or error_code is null)),
  foreign key (organization_id,proposal_id) references public.ai_action_proposals(organization_id,id)
);
create index ai_action_executions_org_idx on public.ai_action_executions(organization_id,started_at);

do $$
declare rel text;
begin
  foreach rel in array array['ai_conversations','ai_messages','ai_action_proposals','ai_action_executions'] loop
    execute format('alter table public.%I enable row level security',rel);
    execute format('revoke all on public.%I from public,anon,authenticated,service_role',rel);
    execute format('grant select on public.%I to authenticated',rel);
    execute format('create policy tenant_read on public.%I for select to authenticated using
      (organization_id in (select m.organization_id from public.organization_members m where m.user_id=(select auth.uid())))',rel);
  end loop;
  foreach rel in array array['ai_conversations','ai_messages'] loop
    execute format('create policy writer_insert on public.%I for insert to authenticated with check
      (created_by=(select auth.uid()) and organization_id in
       (select m.organization_id from public.organization_members m where m.user_id=(select auth.uid()) and m.business_role<>''viewer''))',rel);
  end loop;
end $$;

create policy writer_update on public.ai_conversations for update to authenticated
using (organization_id in (select m.organization_id from public.organization_members m
  where m.user_id=(select auth.uid()) and m.business_role<>'viewer'))
with check (organization_id in (select m.organization_id from public.organization_members m
  where m.user_id=(select auth.uid()) and m.business_role<>'viewer'));
-- Workers recover the exact envelope and key across processes/retries.
grant select on public.ai_action_proposals to service_role;
grant insert (organization_id,title), update (title,archived) on public.ai_conversations to authenticated;
grant insert (organization_id,conversation_id,role,content) on public.ai_messages to authenticated;

-- The typed adapter supplies only sanitized fields. Reject common credential
-- containers and recognizable credential formats even inside arrays or chat text.
create function ai_private.check_content() returns trigger
language plpgsql set search_path='' as $$
declare body text;
begin
  if tg_table_name='ai_messages' then body:=new.content;
  elsif tg_table_name='ai_conversations' then body:=new.title;
  else body:=jsonb_build_array(new.parameters,new.preview)::text;
  end if;
  if body ~* '("?(access[_-]?token|refresh[_-]?token|id[_-]?token|api[_-]?key|authorization|password|client[_-]?secret|code[_-]?verifier|private[_-]?key|cookie|secret|token)"?[[:space:]]*[:=]|bearer[[:space:]]+[a-z0-9._~-]+|sk-[a-z0-9_-]{16,}|-----BEGIN [A-Z ]*PRIVATE KEY-----|eyJ[a-z0-9_-]+\.eyJ[a-z0-9_-]+\.)' then
    raise exception 'Credential material is not allowed in AI history' using errcode='22023';
  end if;
  return new;
end $$;
create trigger check_content before insert or update of title on public.ai_conversations
for each row execute function ai_private.check_content();
create trigger check_content before insert on public.ai_messages
for each row execute function ai_private.check_content();
create trigger check_content before insert on public.ai_action_proposals
for each row execute function ai_private.check_content();

create function ai_private.reject_proposal_edit() returns trigger
language plpgsql set search_path='' as $$
begin
  raise exception 'Proposal envelope is immutable' using errcode='55000';
end $$;
create trigger immutable_envelope before update of id,organization_id,conversation_id,actor_id,model,
  tool,required_permission,parameters,preview,source_hash,proposal_hash,idempotency_key,reinforced,created_at,expires_at
  on public.ai_action_proposals for each row execute function ai_private.reject_proposal_edit();

-- The adapter runs without the user's JWT. Use the same live permission matrix
-- as has_permission and lock the membership until the transition commits.
create function ai_private.require_writer(org uuid, actor uuid, permission text) returns void
language plpgsql set search_path='' as $$
declare member_role public.business_role;
begin
  select m.business_role into member_role from public.organization_members m
    where m.organization_id=org and m.user_id=actor for share;
  if member_role is null or member_role='viewer' or split_part(permission,'.',2) in ('read','export','profile','*')
    or not exists (select from public.role_permissions p where p.role=member_role
      and p.module in (split_part(permission,'.',1),'*') and p.action in (split_part(permission,'.',2),'*')) then
    raise exception 'Action not authorized' using errcode='42501';
  end if;
end $$;

-- All entries share the immutable proposal context. Transition and audit write
-- commit together, including terminal refusals and failed/partial outcomes.
create function ai_private.audit(p public.ai_action_proposals, extra jsonb default '{}') returns void
language sql set search_path='' as $$
  insert into public.organization_audit_log(organization_id,actor_id,action,created_at,details)
  values (p.organization_id,p.actor_id,'ai.' || p.status,clock_timestamp(),jsonb_build_object(
    'proposal_id',p.id,'conversation_id',p.conversation_id,'model',p.model,'tool',p.tool,
    'required_permission',p.required_permission,'parameters',p.parameters,'proposal_hash',p.proposal_hash,'idempotency_key',p.idempotency_key) || extra)
$$;

-- Only a trusted typed adapter can attest the preview, required permission,
-- reinforcement level and source digest. No operational mutation occurs here.
create function public.ai_propose_action(org uuid,chat uuid,actor uuid,model_name text,tool_name text,permission_name text,
  params jsonb,action_preview jsonb,source_digest text,operation_key uuid,deadline timestamptz,reinforced boolean)
returns uuid language plpgsql security definer set search_path='' as $$
declare digest text; p public.ai_action_proposals;
begin
  perform ai_private.require_writer(org,actor,permission_name);
  digest:=encode(sha256(convert_to(jsonb_build_array(org,chat,actor,model_name,tool_name,permission_name,params,
    action_preview,source_digest,operation_key,extract(epoch from deadline),reinforced)::text,'UTF8')),'hex');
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

create function public.ai_confirm_action(proposal uuid,exact_hash text,reinforce boolean default false)
returns text language plpgsql security definer set search_path='' as $$
declare p public.ai_action_proposals; decision_at timestamptz;
begin
  select * into p from public.ai_action_proposals where id=proposal and actor_id=auth.uid() for update;
  if not found then raise exception 'Action not authorized' using errcode='42501'; end if;
  perform ai_private.require_writer(p.organization_id,p.actor_id,p.required_permission);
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
create function public.ai_claim_action(proposal uuid,current_source_hash text) returns text
language plpgsql security definer set search_path='' as $$
declare p public.ai_action_proposals;
begin
  select * into strict p from public.ai_action_proposals where id=proposal for update;
  if p.status<>'confirmed' then raise exception 'No available confirmation' using errcode='55000'; end if;
  perform ai_private.require_writer(p.organization_id,p.actor_id,p.required_permission);
  if p.expires_at<=clock_timestamp() then p.status:='expired';
  elsif p.source_hash is distinct from current_source_hash then p.status:='stale';
  else
    p.status:='running';
    insert into public.ai_action_executions(proposal_id,organization_id) values(p.id,p.organization_id);
  end if;
  update public.ai_action_proposals set status=p.status where id=p.id;
  perform ai_private.audit(p);
  return p.status;
end $$;

create function public.ai_finish_action(proposal uuid,affected integer,failure_code text) returns void
language plpgsql security definer set search_path='' as $$
declare p public.ai_action_proposals;
begin
  select * into strict p from public.ai_action_proposals where id=proposal for update;
  if p.status in ('failed','succeeded') and exists(select from public.ai_action_executions e
    where e.proposal_id=p.id and e.affected_count=affected and e.error_code is not distinct from failure_code) then
    return;
  end if;
  if p.status<>'running' then raise exception 'No pending execution' using errcode='55000'; end if;
  update public.ai_action_executions set finished_at=clock_timestamp(),affected_count=affected,error_code=failure_code
    where proposal_id=p.id;
  p.status:=case when failure_code is null then 'succeeded' else 'failed' end;
  update public.ai_action_proposals set status=p.status where id=p.id;
  perform ai_private.audit(p,jsonb_build_object('affected_count',affected,'error_code',failure_code));
end $$;

revoke all on all functions in schema ai_private from public,anon,authenticated,service_role;
revoke all on function public.ai_propose_action(uuid,uuid,uuid,text,text,text,jsonb,jsonb,text,uuid,timestamptz,boolean),
  public.ai_confirm_action(uuid,text,boolean), public.ai_claim_action(uuid,text), public.ai_finish_action(uuid,integer,text)
  from public,anon,authenticated,service_role;
grant execute on function public.ai_confirm_action(uuid,text,boolean) to authenticated;
grant execute on function public.ai_propose_action(uuid,uuid,uuid,text,text,text,jsonb,jsonb,text,uuid,timestamptz,boolean),
  public.ai_claim_action(uuid,text),public.ai_finish_action(uuid,integer,text) to service_role;
