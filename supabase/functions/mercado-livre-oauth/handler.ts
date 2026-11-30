import { json, preflight } from '../_shared/integrations/helpers.ts';
import type { oauth } from './index.ts';
type Identity = { session: string; actor: string };
export function oauthHandler(
  config: { redirect: string } | null,
  authenticate: (req: Request, org: string, account: string) => Promise<Identity | null>,
  service: ReturnType<typeof oauth> | null,
) {
  return async (request: Request) => {
    const options = preflight(request);
    if (options) return options;
    try {
      const url = new URL(request.url);
      if (request.method === 'GET') {
        if (!config || !service) return json({ erro: 'Integração não configurada.' }, 503);
        const callback = new URL(config.redirect);
        if (url.origin !== callback.origin || url.pathname !== callback.pathname) return json({}, 400);
        if (url.searchParams.getAll('state').length !== 1 || url.searchParams.getAll('code').length !== 1) {
          return json({}, 400);
        }
        const fixed = new URLSearchParams(url.searchParams);
        fixed.delete('state');
        fixed.delete('code');
        if (fixed.toString() !== callback.searchParams.toString()) return json({}, 400);
        return json({
          status: await service.callback(
            url.searchParams.get('state') ?? '',
            url.searchParams.get('code') ?? '',
          ),
        });
      }
      if (request.method !== 'POST') return json({}, 405);
      const { org, account, action } = await request.json();
      const identity = await authenticate(request, org, account);
      if (!identity) return json({}, 403);
      if (action === 'status' && (!config || !service)) return json({ status: 'unconfigured' });
      if (!config || !service) return json({ erro: 'Integração não configurada.' }, 503);
      if (action === 'status') return json({ connected: await service.status(identity.session) });
      if (action === 'disconnect') return json(await service.disconnect(org, account));
      if (action && action !== 'start') return json({}, 400);
      return json({ url: await service.start(org, account, identity.session) });
    } catch {
      return json({ erro: 'Não foi possível concluir a conexão.' }, 400);
    }
  };
}
