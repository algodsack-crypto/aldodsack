insert into public.role_permissions(role,module,action) values
  ('manager','ai','read'),('manager','ai','operate'),
  ('operator','ai','read'),('operator','ai','operate'),
  ('viewer','ai','read');

create table public.ai_model_preferences (
  organization_id uuid not null,
  user_id uuid not null,
  preferred_model text check (preferred_model=btrim(preferred_model) and char_length(preferred_model) between 1 and 200),
  primary key (organization_id,user_id),
  foreign key (organization_id,user_id) references public.organization_members(organization_id,user_id) on delete cascade
);

alter table public.ai_model_preferences enable row level security;
revoke all on public.ai_model_preferences from public, anon, authenticated, service_role;
grant select, insert, update on public.ai_model_preferences to authenticated;

create policy own_model_preference_read on public.ai_model_preferences
  for select to authenticated
  using (user_id=(select auth.uid()) and public.has_permission('ai','read',organization_id));

create policy own_model_preference_insert on public.ai_model_preferences
  for insert to authenticated
  with check (user_id=(select auth.uid()) and public.has_permission('ai','operate',organization_id));

create policy own_model_preference_update on public.ai_model_preferences
  for update to authenticated
  using (user_id=(select auth.uid()) and public.has_permission('ai','operate',organization_id))
  with check (user_id=(select auth.uid()) and public.has_permission('ai','operate',organization_id));
