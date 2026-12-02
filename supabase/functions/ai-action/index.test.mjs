import test from 'node:test';
import assert from 'node:assert/strict';

const valid = {
  action: 'prepare', organization_id: '10000000-0000-4000-8000-000000000001',
  conversation_id: '20000000-0000-4000-8000-000000000001', model: 'gpt-test',
  tool: 'propose_sync_retry', parameters: { job_id: '30000000-0000-4000-8000-000000000001' },
  operation_key: '40000000-0000-4000-8000-000000000001',
};

test('prepara via RPC confiável usando somente ator autenticado e campos tipados', async () => {
  const { aiActionHandler } = await import('./index.ts');
  let call;
  const handler = aiActionHandler({
    authenticate: async () => 'actor',
    prepare: async input => { call = input; return { id: 'proposal', proposal_hash: 'a'.repeat(64), preview: {} }; },
  });
  const response = await handler(new Request('https://example.test', { method: 'POST',
    headers: { authorization: 'Bearer token' }, body: JSON.stringify(valid) }));
  assert.equal(response.status, 200);
  assert.equal(call.actor, 'actor');
  assert.deepEqual(call.parameters, valid.parameters);
  assert.equal(JSON.stringify(call).includes('permission'), false);
  assert.deepEqual(await response.json(), { proposal: { id: 'proposal', proposal_hash: 'a'.repeat(64), preview: {} } });
});

test('rejeita sessão, tenant, ferramenta e envelope forjados antes do RPC', async () => {
  const { aiActionHandler } = await import('./index.ts');
  let calls = 0;
  const handler = aiActionHandler({ authenticate: async request => request.headers.has('authorization') ? 'actor' : null,
    prepare: async () => { calls++; return {}; } });
  const cases = [
    [{ ...valid, organization_id: 'other' }, true],
    [{ ...valid, tool: 'execute_stock', permission: 'inventory.adjust' }, true],
    [{ ...valid, action: 'execute' }, true],
    [valid, false],
  ];
  for (const [body, authorized] of cases) {
    const response = await handler(new Request('https://example.test', { method: 'POST',
      headers: authorized ? { authorization: 'Bearer token' } : {}, body: JSON.stringify(body) }));
    assert.equal(response.status, authorized ? 400 : 403);
  }
  assert.equal(calls, 0);
});

test('não devolve erro interno, segredo ou diagnóstico de banco', async () => {
  const { aiActionHandler } = await import('./index.ts');
  const handler = aiActionHandler({ authenticate: async () => 'actor', prepare: async () => {
    throw Error('service_role=secret SQL select private');
  } });
  const response = await handler(new Request('https://example.test', { method: 'POST',
    headers: { authorization: 'Bearer token' }, body: JSON.stringify(valid) }));
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { erro: 'Não foi possível preparar a ação.' });
});
