import { createClient } from '@supabase/supabase-js';

const url = import.meta.env.VITE_SUPABASE_URL?.trim();
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim();

const fetchWithTokenTimeout: typeof fetch = (input, init) => {
  const request = input instanceof Request ? input : undefined;
  const { method = request?.method, signal: caller = request?.signal } = init ?? {};
  if (
    method?.toUpperCase() !== 'POST' ||
    (request?.url ?? String(input)).split(/[?#]/, 1)[0] !== `${url}/auth/v1/token`
  ) {
    return fetch(input, init);
  }

  const timeout = AbortSignal.timeout(12_000);
  const signal = caller ? AbortSignal.any([caller, timeout]) : timeout;
  return fetch(input, { ...init, signal });
};

export const supabase =
  url === 'https://hjtdappsrhbxgjzeexdd.supabase.co' && key?.startsWith('sb_publishable_')
    ? createClient(url, key, {
        global: { fetch: fetchWithTokenTimeout },
        auth: {
          autoRefreshToken: true,
          persistSession: true,
          detectSessionInUrl: true,
        },
      })
    : null;
