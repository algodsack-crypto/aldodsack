export async function handle(
  request: Request, base?: string, key?: string, send: typeof fetch = fetch,
): Promise<Response> {
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  }
  const reply = (data: unknown, status: number) => Response.json(data, { status, headers: cors })
  if (request.method === 'OPTIONS') return new Response(null, { headers: cors })
  if (request.method !== 'POST') return reply({ erro: 'Método inválido' }, 405)
  const Authorization = request.headers.get('Authorization')
  if (!Authorization?.match(/^Bearer \S+$/i)) return reply({ erro: 'Autenticação necessária' }, 401)
  if (!base || !key) return reply({ erro: 'Configuração indisponível' }, 500)
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reply({ erro: 'Comando inválido' }, 400)
  const headers = { Authorization, apikey: key, 'Content-Type': 'application/json' }
  try {
    const user = await send(base + '/auth/v1/user', { headers })
    if (!user.ok) return reply({ erro: 'Falha na autenticação' }, user.status)
    const { id } = await user.json()
    if (!id) return reply({ erro: 'Usuário inválido' }, 401)
    const result = await send(base + '/rest/v1/rpc/apply_inventory_command', {
      method: 'POST', headers, body: JSON.stringify({ ...body, actor_id: id }),
    })
    if (!result.ok) {
      const { code } = await result.json()
      if (code === '23514') return reply({ erro: 'Saldo ou reserva insuficiente' }, 409)
      if (code === '42501') return reply({ erro: 'Permissão insuficiente' }, 403)
      return reply({ erro: 'Falha ao aplicar comando' }, result.status)
    }
    return reply(await result.json(), 200)
  } catch {
    return reply({ erro: 'Serviço de estoque indisponível' }, 502)
  }
}

if (import.meta.main && typeof Deno !== 'undefined') {
  Deno.serve(request => handle(request, Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_ANON_KEY')))
}
