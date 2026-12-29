-- Tickets never cross the desktop API. The worker uses the same protected ML client as invoices.
create function ml_private.queue_full(o uuid,a uuid,manual boolean) returns boolean
language plpgsql set search_path='' as $$
declare current_row ml_private.full_control; ticket uuid; target text;
begin
 if not exists(select from ml_private.accounts m join public.marketplace_accounts p
   on (p.organization_id,p.channel,p.id)=(m.org,'ML',m.account)
   where (m.org,m.account)=(o,a) and not m.recovery and p.status='connected'
    and p.capabilities?&array['catalog.read','orders.read','stock.read','shipping.read']) then return false; end if;
 insert into ml_private.full_control(org,account) values(o,a) on conflict do nothing;
 select * into current_row from ml_private.full_control where (org,account)=(o,a) for update;
 if current_row.paused or current_row.queued>now()-interval '1 minute'
    or (current_row.finished is null and current_row.queued>now()-interval '3 minutes')
    or (not manual and current_row.queued>now()-interval '4 minutes') then return false; end if;
 if current_row.finished is null and current_row.queued is not null then
   insert into ml_private.automation_log(org,account,kind,event,errors) values(o,a,'full','timeout',1);
 end if;
 select rtrim(decrypted_secret,'/') into strict target from vault.decrypted_secrets where name='project_url';
 update ml_private.full_control set cycle=gen_random_uuid(),queued=now(),started=null,finished=null
   where (org,account)=(o,a) returning cycle into ticket;
 perform net.http_post(url:=target||'/functions/v1/mercado-livre-invoices',
   headers:='{"Content-Type":"application/json"}'::jsonb,body:=jsonb_build_object('action','full_sync','cycle',ticket),
   timeout_milliseconds:=135000);
 return true;
end $$;
create function ml_private.schedule_full() returns void language plpgsql set search_path='' as $$
begin
 perform ml_private.queue_full(m.org,m.account,false) from ml_private.accounts m where not m.recovery;
end $$;
revoke all on function ml_private.queue_full(uuid,uuid,boolean),ml_private.schedule_full() from public,anon,authenticated,service_role;
do $$begin
 if to_regprocedure('cron.schedule(text,text,text)') is not null then
   execute 'select cron.schedule($1,$2,$3)' using 'algod-full','*/5 * * * *','select ml_private.schedule_full()';
 end if;
end $$;

create function public.full_action(org_id uuid,account_id uuid,command text) returns jsonb
language plpgsql security definer set search_path='' as $$
begin
 if not ml_private.full_access(org_id,account_id) or not public.has_permission('sync','retry',org_id)
   or (command<>'run' and not public.has_permission('settings','write',org_id))
   then raise exception 'Acesso negado' using errcode='42501';end if;
 if command='run' then
   if not ml_private.queue_full(org_id,account_id,true) then
     raise exception 'Confira a conexão e a pausa da rotina ou aguarde a sincronização em andamento.' using errcode='22023';end if;
 elsif command in ('pause','resume') then
   insert into ml_private.full_control(org,account,paused) values(org_id,account_id,command='pause')
     on conflict(org,account) do update set paused=excluded.paused;
 else raise exception 'Comando inválido' using errcode='22023';end if;
 insert into ml_private.automation_log(org,account,kind,event) values(org_id,account_id,'full',command);
 insert into public.organization_audit_log(organization_id,actor_id,action,details)
   values(org_id,auth.uid(),'full.'||command,jsonb_build_object('account',account_id));
 return jsonb_build_object('queued',case when command='run' then 1 else 0 end);
end $$;

-- Previous desktop clients do not recognize the new routine.
create function public.automation_center_v2(org_id uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare original jsonb; enabled boolean:=false; result jsonb:='[]'; acc jsonb; a uuid;
 c ml_private.full_control; entries jsonb; rec jsonb; last_log ml_private.automation_log; ready boolean;
begin
 original:=public.automation_center(org_id);
 if not public.has_permission('sync','read',org_id) then return original;end if;
 if to_regclass('cron.job') is not null then
   execute 'select exists(select from cron.job where active and jobname=''algod-full'')' into enabled;
 end if;
 for acc in select value from jsonb_array_elements(original->'accounts') loop
   a:=(acc->>'id')::uuid;
   if ml_private.full_access(org_id,a) then
     select * into c from ml_private.full_control where (org,account)=(org_id,a);
     select capabilities?&array['catalog.read','orders.read','stock.read','shipping.read'] into ready
      from public.marketplace_accounts where (organization_id,channel,id)=(org_id,'ML',a);
     select * into last_log from ml_private.automation_log where (org,account,kind)=(org_id,a,'full')
       and event in ('completed','timeout') order by at_time desc limit 1;
     select coalesce(jsonb_agg(entry order by (entry->>'at')::timestamptz desc),'[]') into entries from (
       select value as entry from jsonb_array_elements(acc->'history')
       union all
       (select jsonb_build_object('kind',kind,'at',at_time,'total',total,'errors',errors,'event',event)
        from ml_private.automation_log where (org,account,kind)=(org_id,a,'full') order by at_time desc limit 30)
     ) r;
     rec:=jsonb_build_object('kind','full','minutes',5,'configured',ready,'paused',coalesce(c.paused,false),
       'scheduled',enabled,'running',coalesce(c.finished is null and c.queued>now()-interval '3 minutes',false),
       'stalled',coalesce(c.finished is null and c.queued<=now()-interval '3 minutes',false),
       'used',0,'waiting',0,'last',last_log.at_time,'total',last_log.total,'errors',coalesce(last_log.errors,0),
       'next',case when ready and enabled and not coalesce(c.paused,false) and (acc->>'connected')::boolean
         then date_bin('5 minutes',now(),timestamptz '2000-01-01 UTC')+interval '5 minutes' end);
     acc:=acc||jsonb_build_object('history',entries,'routines',(acc->'routines')||jsonb_build_array(rec));
   end if;
   result:=result||jsonb_build_array(acc);
 end loop;
 return original||jsonb_build_object('accounts',result);
end $$;
revoke all on function public.full_action(uuid,uuid,text),public.automation_center_v2(uuid) from public,anon,service_role;
grant execute on function public.full_action(uuid,uuid,text),public.automation_center_v2(uuid) to authenticated;
