import { json } from '../_shared/integrations/helpers.ts';

export type Release = { version: string; signature: string; url: string; notes?: string; published_at: string };
const semver = /^\d+\.\d+\.\d+$/;
const newer = (left: string, right: string) => {
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
};

export function feed(load: (target: string, arch: string) => Promise<Release | null>) {
  return async (request: Request) => {
    if (!request.headers.get('authorization')?.startsWith('Bearer ')) return json({}, 401);
    const parts = new URL(request.url).pathname.split('/').filter(Boolean).slice(-3);
    const [target, arch, current] = parts;
    if (target !== 'windows' || !['x86_64', 'aarch64'].includes(arch) || !semver.test(current)) return json({}, 400);
    const release = await load(target, arch);
    if (!release || !semver.test(release.version) || !newer(release.version, current)) return new Response(null, { status: 204 });
    if (!release.signature || !release.url.startsWith('https://')) return json({}, 503);
    return json({ version: release.version, notes: release.notes ?? '', pub_date: release.published_at, platforms: { [`${target}-${arch}`]: { signature: release.signature, url: release.url } } });
  };
}

if (import.meta.main) {
  const { createClient } = await import('npm:@supabase/supabase-js@2.119.2');
  const url = Deno.env.get('SUPABASE_URL')!, key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const client = createClient(url, key, { auth: { persistSession: false } });
  Deno.serve(feed(async (target, arch) => {
    const { data } = await client.from('desktop_releases').select('*').eq('channel', 'stable').eq('target', target).eq('arch', arch).eq('active', true).order('published_at', { ascending: false }).limit(1).maybeSingle();
    if (!data) return null;
    const { data: signed } = await client.storage.from('desktop-releases').createSignedUrl(data.artifact_path, 300);
    return signed?.signedUrl ? { ...data, url: signed.signedUrl } : null;
  }));
}
