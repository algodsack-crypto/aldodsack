import test from 'node:test';
import assert from 'node:assert/strict';

test('provider configuration parser accepts complete private configuration and rejects incomplete values', async () => {
  const { parseProviderConfiguration } = await import('./provider-config.ts');
  assert.deepEqual(parseProviderConfiguration({ redirect:'https://example.test/callback',encryptionKey:'base64',clientId:'id' }),
    { redirect:'https://example.test/callback',encryptionKey:'base64',clientId:'id' });
  assert.equal(parseProviderConfiguration({ redirect:'http://example.test',encryptionKey:'base64' }),null);
  assert.equal(parseProviderConfiguration({ redirect:'https://example.test' }),null);
});
