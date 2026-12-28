import test from 'node:test';
import assert from 'node:assert/strict';
const req = (path, auth = true) => new Request('https://example.test/' + path, { headers: auth ? { authorization: 'Bearer session' } : {} });

test('updater feed requires auth and validates platform/version/channel', async () => {
  const { feed } = await import('./index.ts');
  const handler = feed(async () => null);
  assert.equal((await handler(req('windows/x86_64/0.1.0', false))).status, 401);
  assert.equal((await handler(req('linux/x86_64/0.1.0'))).status, 400);
  assert.equal((await handler(req('windows-nightly/x86_64/0.1.0'))).status, 400);
  assert.equal((await handler(req('windows/x86_64/bad'))).status, 400);
});

test('updater returns 204 or a signed Tauri payload', async () => {
  const { feed } = await import('./index.ts');
  const release = { version: '0.2.0', signature: 'signed', url: 'https://signed.test/app.exe', published_at: '2026-11-29T00:00:00Z' };
  assert.equal((await feed(async () => release)(req('windows/x86_64/0.2.0'))).status, 204);
  assert.equal((await feed(async () => ({ ...release, version: '0.9.0' }))(req('windows/x86_64/1.0.0'))).status, 204);
  assert.equal((await feed(async () => ({ ...release, version: '1.0.0' }))(req('windows/x86_64/0.9.9'))).status, 200);
  const response = await feed(async () => release)(req('windows/x86_64/0.1.0'));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).platforms['windows-x86_64'].signature, 'signed');
  assert.equal((await feed(async () => ({ ...release, url: 'http://unsafe' }))(req('windows/x86_64/0.1.0'))).status, 503);
});

test('updater emits minimum, mandatory and compatibility metadata for the selected channel', async () => {
  const { feed } = await import('./index.ts');
  let selected;
  const release = {
    version: '0.4.0', minimum_version: '0.3.0', mandatory: false, channel: 'beta', target: 'windows', arch: 'aarch64',
    signature: 'signed', url: 'https://signed.test/app.exe', published_at: '2026-11-29T12:00:00Z', notes: 'Beta',
  };
  const response = await feed(async (target, arch, channel) => {
    selected = { target, arch, channel };
    return release;
  })(req('windows-beta/aarch64/0.2.0'));
  assert.deepEqual(selected, { target: 'windows', arch: 'aarch64', channel: 'beta' });
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.minimum_version, '0.3.0');
  assert.equal(payload.mandatory, true);
  assert.equal(payload.channel, 'beta');
  assert.equal(payload.target, 'windows');
  assert.equal(payload.arch, 'aarch64');
  assert.equal(payload.platforms['windows-beta'].signature, 'signed');
  assert.equal(payload.platforms['windows-beta-aarch64'], undefined);
});

test('updater rejects malformed, unsigned and incompatible release records', async () => {
  const { feed } = await import('./index.ts');
  const base = { version: '0.2.0', minimum_version: '0.1.0', mandatory: false, channel: 'stable', target: 'windows', arch: 'x86_64', signature: 'signed', url: 'https://signed.test/app.exe', published_at: '2026-11-29T00:00:00Z' };
  assert.equal((await feed(async () => ({ ...base, signature: '' }))(req('windows-stable/x86_64/0.1.0'))).status, 503);
  assert.equal((await feed(async () => ({ ...base, minimum_version: 'broken' }))(req('windows-stable/x86_64/0.1.0'))).status, 503);
  assert.equal((await feed(async () => ({ ...base, arch: 'aarch64' }))(req('windows-stable/x86_64/0.1.0'))).status, 204);
});

test('a notificação estável mantém o instalador da versão e a assinatura sem link temporário',async()=>{
  const {feed,installerUrl}=await import('./index.ts');
  const path='stable/0.2.39/Gerenciador E-commerce_0.2.39_x64-setup.exe';
  const url=installerUrl('https://project.supabase.co','0.2.39','stable','x86_64',path);
  assert.equal(url,'https://project.supabase.co/storage/v1/object/public/desktop-installers/stable/0.2.39/Gerenciador%20E-commerce_0.2.39_x64-setup.exe');
  const handler=feed(async()=>({version:'0.2.39',signature:'verified-by-tauri',url,published_at:'2026-12-28T15:15:00Z'}));
  const response=await handler(req('windows-stable/x86_64/0.2.38'));
  assert.deepEqual((await response.json()).platforms['windows-stable'],{url,signature:'verified-by-tauri'});
  for(const [v,c,a,p] of [['0.2.40','stable','x86_64',path],['0.2.39','stable','x86_64','stable/latest.exe'],
    ['0.2.39','beta','x86_64',path],['0.2.39','stable','aarch64',path],['0.2.39','stable','x86_64',path+'?token=x']])
    assert.equal(installerUrl('https://project.supabase.co',v,c,a,p),null);
});

test('indisponibilidade do registro não é confundida com ausência de atualização',async()=>{
  const {feed}=await import('./index.ts');
  const response=await feed(async()=>{throw Error('sensitive')})(req('windows-stable/x86_64/0.2.38'));
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{error:'release_service_unavailable'});
});
