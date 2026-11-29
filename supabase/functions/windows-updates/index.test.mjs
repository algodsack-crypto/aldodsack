import test from 'node:test';
import assert from 'node:assert/strict';
const req = (path, auth = true) => new Request('https://example.test/' + path, { headers: auth ? { authorization: 'Bearer session' } : {} });

test('updater feed requires auth and validates platform/version', async () => {
  const { feed } = await import('./index.ts');
  const handler = feed(async () => null);
  assert.equal((await handler(req('windows/x86_64/0.1.0', false))).status, 401);
  assert.equal((await handler(req('linux/x86_64/0.1.0'))).status, 400);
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
