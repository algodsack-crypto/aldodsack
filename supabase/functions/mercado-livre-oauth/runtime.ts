import { config, database, encryption, required } from '../_shared/integrations/ml-server.ts';
import { oauth } from './index.ts';
import { oauthStore } from './store.ts';
import { oauthHandler } from './handler.ts';
export function serveOAuth() {
  const db = database(), settings = config();
  const service = oauth(settings, oauthStore(db, encryption(required('ML_ENCRYPTION_KEY'))), fetch);
  Deno.serve(oauthHandler(settings, async (request, org, account) => {
    const authorization = request.headers.get('authorization');
    if (!authorization?.startsWith('Bearer ')) return null;
    const response = await fetch(required('SUPABASE_URL') + '/auth/v1/user', {
      redirect: 'error',
      headers: { Authorization: authorization, apikey: required('SUPABASE_ANON_KEY') },
    });
    if (!response.ok) return null;
    const { id: actor } = await response.json();
    const claims = JSON.parse(atob(authorization.split('.')[1].replaceAll('-', '+').replaceAll('_', '/')));
    if (!claims.session_id || claims.sub !== actor) return null;
    const rows =
      await db`select 1 from marketplace_accounts a join organization_members m using(organization_id)
      where a.organization_id=${org} and a.channel='ML' and a.id=${account} and m.user_id=${actor} and m.role in ('member','owner')`;
    return rows.length ? { actor, session: [actor, claims.session_id, org, account].join('/') } : null;
  }, service));
}
