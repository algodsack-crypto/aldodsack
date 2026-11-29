import postgres from 'npm:postgres@3.4.7';
export const required = (name: string) => {
  const value = Deno.env.get(name);
  if (!value) throw Error('missing_configuration');
  return value;
};
export const database = () =>
  postgres(required('SUPABASE_DB_URL'), { prepare: false, max: 3, onnotice: () => {} });
export type Database = ReturnType<typeof database>;
export const config = () => ({
  clientId: required('ML_CLIENT_ID'),
  clientSecret: required('ML_CLIENT_SECRET'),
  redirect: required('ML_REDIRECT_URI'),
});
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const b64 = (b: Uint8Array) => btoa(Array.from(b, (c) => String.fromCharCode(c)).join(''));
export function encryption(encoded: string) {
  const key = crypto.subtle.importKey('raw', bytes(encoded), 'AES-GCM', false, ['encrypt', 'decrypt']);
  return {
    async seal(value: unknown, context: string) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt(
        { name: 'AES-GCM', iv, additionalData: new TextEncoder().encode(context) },
        await key,
        new TextEncoder().encode(JSON.stringify(value)),
      );
      return b64(iv) + '.' + b64(new Uint8Array(data));
    },
    async open(cipher: string, context: string) {
      const [iv, data] = cipher.split('.');
      const plain = await crypto.subtle.decrypt(
        { name: 'AES-GCM', iv: bytes(iv), additionalData: new TextEncoder().encode(context) },
        await key,
        bytes(data),
      );
      return JSON.parse(new TextDecoder().decode(plain));
    },
  };
}
export type Vault = ReturnType<typeof encryption>;
