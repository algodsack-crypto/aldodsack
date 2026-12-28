import { json } from '../_shared/integrations/helpers.ts';

export type Release = {
  version: string;
  signature: string;
  url: string;
  notes?: string;
  published_at: string;
  minimum_version?: string | null;
  mandatory?: boolean;
  channel?: 'stable' | 'beta';
  target?: string;
  arch?: string;
};
const semver = /^\d+\.\d+\.\d+$/;
const compare = (left: string, right: string) => {
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
};

// The stable x64 workflow uploads this identical, signed NSIS artifact to both buckets.
// Use only the versioned public copy. A moving latest.exe could differ from the manifest.
export function installerUrl(origin:string, version:string, channel:string, arch:string, path:string){
  if(channel!=='stable'||arch!=='x86_64'||!semver.test(version))return null;
  const filename='Gerenciador E-commerce_'+version+'_x64-setup.exe';
  if(path!=='stable/'+version+'/'+filename)return null;
  const base=new URL(origin);
  if(base.protocol!=='https:')return null;
  return new URL('/storage/v1/object/public/desktop-installers/stable/'+version+'/'+encodeURIComponent(filename),base).href;
}

export function feed(load: (target: string, arch: string, channel: 'stable' | 'beta') => Promise<Release | null>) {
  return async (request: Request) => {
    if (!request.headers.get('authorization')?.startsWith('Bearer ')) return json({}, 401);
    const parts = new URL(request.url).pathname.split('/').filter(Boolean).slice(-3);
    const [targetAndChannel, arch, current] = parts;
    const match = /^(windows)(?:-(stable|beta))?$/.exec(targetAndChannel ?? '');
    const target = match?.[1], channel = (match?.[2] ?? 'stable') as 'stable' | 'beta';
    if (!target || !['x86_64', 'aarch64'].includes(arch) || !semver.test(current)) return json({}, 400);
    let release: Release | null;
    try { release = await load(target, arch, channel); }
    catch { return json({ error: 'release_service_unavailable' }, 503); }
    if (!release || !semver.test(release.version) || compare(release.version, current) <= 0) return new Response(null, { status: 204 });
    const minimumVersion = release.minimum_version ?? '0.0.0';
    if (!semver.test(minimumVersion) || !release.signature || !release.url.startsWith('https://') || Number.isNaN(Date.parse(release.published_at))) return json({}, 503);
    if ((release.channel && release.channel !== channel) || (release.target && release.target !== target) || (release.arch && release.arch !== arch)) return new Response(null, { status: 204 });
    const mandatory = release.mandatory === true || compare(current, minimumVersion) < 0;
    const platformKey = match?.[2] ? targetAndChannel : `${target}-${arch}`;
    return json({ version: release.version, notes: release.notes ?? '', pub_date: release.published_at, minimum_version: minimumVersion, mandatory, channel, target, arch,
      platforms: { [platformKey]: { signature: release.signature, url: release.url } } });
  };
}

if (import.meta.main) {
  const { createClient } = await import('npm:@supabase/supabase-js@2.119.2');
  const url = Deno.env.get('SUPABASE_URL')!, key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
  const client = createClient(url, key, { auth: { persistSession: false } });
  Deno.serve(feed(async (target, arch, channel) => {
    const { data, error } = await client.from('desktop_releases').select('*').eq('channel', channel).eq('target', target).eq('arch', arch).eq('active', true).order('published_at', { ascending: false }).limit(1).abortSignal(AbortSignal.timeout(8000)).maybeSingle();
    if (error) throw error;
    if (!data) return null;
    const installer = installerUrl(url, data.version, channel, arch, data.artifact_path);
    if (installer) return { ...data, url: installer };
    const { data: signed } = await client.storage.from('desktop-releases').createSignedUrl(data.artifact_path, 300);
    if (!signed?.signedUrl) throw Error('installer_unavailable');
    return { ...data, url: signed.signedUrl };
  }));
}
