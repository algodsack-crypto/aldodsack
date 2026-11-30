import { database, encryption, required } from '../_shared/integrations/ml-server.ts';
import { oauth } from './index.ts';
import { oauthStore } from './store.ts';
import { oauthHandler } from './handler.ts';
import { json, preflight } from '../_shared/integrations/helpers.ts';
import { loadProviderConfiguration } from '../_shared/integrations/provider-config.ts';

function optionalConfig() {
  const clientId = Deno.env.get('ML_CLIENT_ID'), clientSecret = Deno.env.get('ML_CLIENT_SECRET');
  const redirect = Deno.env.get('ML_REDIRECT_URI'), key = Deno.env.get('ML_ENCRYPTION_KEY');
  return clientId && clientSecret && redirect && key ? { settings: { clientId, clientSecret, redirect }, key } : null;
}
async function requestOrganization(db: ReturnType<typeof database>,request:Request){
  if(request.method==='POST')try{return String((await request.clone().json()).org??'')}catch{return''}
  const state=new URL(request.url).searchParams.get('state');if(!state)return'';
  const bytes=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(state)));
  const hash=Array.from(bytes,value=>value.toString(16).padStart(2,'0')).join('');
  const[row]=await db`select organization_id from public.integration_oauth where state_hash=${hash}`;
  return row?String(row.organization_id):'';
}
export function serveOAuth() {
  Deno.serve(async request => {
    const options = preflight(request);
    if (options) return options;
    let db: ReturnType<typeof database> | undefined;
    try {
      db = database();
      const organizationId=await requestOrganization(db,request);
      const stored=organizationId?await loadProviderConfiguration(db,organizationId,'ML'):null;
      const configured=stored?.clientId&&stored.clientSecret?{settings:{clientId:stored.clientId,
        clientSecret:stored.clientSecret,redirect:stored.redirect},key:stored.encryptionKey}:optionalConfig();
      const service = configured ? oauth(configured.settings, oauthStore(db, encryption(configured.key)), fetch) : null;
      return await oauthHandler(configured?.settings ?? null, async (incoming, org, account) => {
        const authorization = incoming.headers.get('authorization');
        if (!authorization?.startsWith('Bearer ')) return null;
        const response = await fetch(required('SUPABASE_URL') + '/auth/v1/user', {
          redirect: 'error', headers: { Authorization: authorization, apikey: required('SUPABASE_ANON_KEY') },
        });
        if (!response.ok) return null;
        const { id: actor } = await response.json();
        const claims = JSON.parse(atob(authorization.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
        if (!claims.session_id || claims.sub !== actor) return null;
        const rows = await db!`select 1 from marketplace_accounts a join organization_members m using(organization_id)
          where a.organization_id=${org} and a.channel='ML' and a.id=${account}
          and m.user_id=${actor} and m.role in ('member','owner')`;
        return rows.length ? { actor, session: [actor, claims.session_id, org, account].join('/') } : null;
      }, service)(request);
    } catch {
      return json({ erro: 'Integração indisponível.' }, 503);
    } finally {
      if (db) await db.end();
    }
  });
}
