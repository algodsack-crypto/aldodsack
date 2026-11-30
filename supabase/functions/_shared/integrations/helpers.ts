// Callers supply a server-side JWT verifier and an operation-specific membership check.
export async function authorize(
  request: Request, organizationId: string,
  verify: (jwt: string) => Promise<string | null>,
  permitted: (userId: string, organizationId: string) => Promise<boolean>,
) {
  const match = /^Bearer ([^\s,]+)$/i.exec(request.headers.get('authorization') ?? '');
  if (!match || !organizationId) return null;
  const userId = await verify(match[1]);
  return userId && await permitted(userId, organizationId) ? userId : null;
}

// Provider bodies and messages may contain credentials, even inside nested fields.
export function redact(error: { status?: unknown }) {
  return typeof error.status === 'number' && Number.isInteger(error.status)
    && error.status >= 100 && error.status <= 599 ? { status: error.status } : {};
}

export function providerError(status: number) {
  return { code: status === 429 ? 'rate_limited' : 'provider_error',
    retryable: status === 429 || status === 408 || (status >= 500 && status <= 599) };
}

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

export function preflight(request: Request) {
  return request.method === 'OPTIONS' ? new Response(null, { status: 204, headers: corsHeaders }) : null;
}

export function json(value: unknown, status = 200) {
  return Response.json(value, { status, headers: { ...corsHeaders, 'Cache-Control': 'no-store' } });
}
