import * as sdk from '@supabase/supabase-js';
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', { spy: true });

const origin = 'https://hjtdappsrhbxgjzeexdd.supabase.co';
const tokenUrl = `${origin}/auth/v1/token`;
const transport = vi.fn<typeof fetch>();
let client: sdk.SupabaseClient;
let sdkFetch: typeof fetch;

beforeAll(async () => {
  vi.stubEnv('VITE_SUPABASE_URL', origin);
  vi.stubEnv('VITE_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_fixture');
  vi.stubGlobal('fetch', transport);
  client = (await import('./supabase')).supabase!;
  sdkFetch = vi.mocked(sdk.createClient).mock.calls[0][2]!.global!.fetch!;
  await client.auth.initialize();
});

beforeEach(() => {
  vi.useFakeTimers();
  // O relógio simulado do Vitest não controla o timeout nativo do Node.
  vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(new DOMException('Timeout', 'TimeoutError')), ms);
    return controller.signal;
  });
  transport.mockImplementation((_input, init) => new Promise((_resolve, reject) => {
    const signal = init?.signal;
    signal?.throwIfAborted();
    signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
});

afterEach(() => {
  transport.mockReset();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

afterAll(async () => {
  await client?.auth.dispose();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it('interrompe o grant de senha aos 12 s com erro de transporte recuperável pelo SDK', async () => {
  const pending = client.auth.signInWithPassword({ email: 'test@example.invalid', password: 'fixture' });
  await vi.advanceTimersByTimeAsync(11_999);
  const [input, init] = transport.mock.calls[0];
  expect(input).toBe(`${tokenUrl}?grant_type=password`);
  expect(init?.method).toBe('POST');
  expect(init?.signal?.aborted).toBe(false);

  await vi.advanceTimersByTimeAsync(1);
  const { error } = await pending;
  expect(sdk.isAuthRetryableFetchError(error)).toBe(true);
  expect(error?.status).toBe(0);
});

it('permite que o SDK repita a renovação após o timeout', async () => {
  const pending = client.auth.refreshSession({ refresh_token: 'fixture' });
  await vi.advanceTimersByTimeAsync(12_000);
  expect(transport.mock.calls[0][0]).toBe(`${tokenUrl}?grant_type=refresh_token`);
  expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(transport.mock.calls.length).toBeGreaterThan(1);
  expect(sdk.isAuthRetryableFetchError((await pending).error)).toBe(true);
});

it('propaga o motivo de cancelamento do chamador antes do timeout', async () => {
  const controller = new AbortController();
  const pending = sdkFetch(new URL(tokenUrl), { method: 'post', signal: controller.signal });
  controller.abort(new Error('cancelado'));
  await expect(pending).rejects.toBe(controller.signal.reason);
});

it('respeita o cancelamento herdado de um Request', async () => {
  const controller = new AbortController();
  const request = new Request(tokenUrl, { method: 'POST', signal: controller.signal });
  const pending = sdkFetch(request);
  controller.abort();
  await expect(pending).rejects.toBe(controller.signal.reason);
});

it('respeita a substituição do sinal do Request e mantém a resposta HTTP', async () => {
  const request = new Request(tokenUrl, { method: 'POST', signal: AbortSignal.abort() });
  const response = new Response(null, { status: 400 });
  transport.mockResolvedValueOnce(response);
  await expect(sdkFetch(request, { signal: null })).resolves.toBe(response);
  expect(transport.mock.calls[0][1]?.signal?.aborted).toBe(false);
});

it('limita o POST com sinal próprio sem cancelar o sinal do chamador', async () => {
  const { signal } = new AbortController();
  const request = new Request(`${tokenUrl}?grant_type=pkce`, { method: 'POST', signal });
  const result = expect(sdkFetch(request)).rejects.toMatchObject({ name: 'TimeoutError' });
  await vi.advanceTimersByTimeAsync(12_000);
  await result;
  expect(signal.aborted).toBe(false);
});

it.each([
  ['GET', tokenUrl],
  ['POST', `${tokenUrl}/extra`],
  ['POST', `${origin}/auth/v1/logout`],
  ['POST', `${origin}/rest/v1/items`],
  ['POST', 'https://other.invalid/auth/v1/token'],
])('mantém intacto o pedido %s %s', async (method, input) => {
  const init = { method, signal: new AbortController().signal };
  const response = new Response();
  transport.mockResolvedValueOnce(response);
  await expect(sdkFetch(input, init)).resolves.toBe(response);
  expect(transport.mock.calls[0][0]).toBe(input);
  expect(transport.mock.calls[0][1]).toBe(init);
});
