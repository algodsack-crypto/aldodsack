import test from 'node:test';
import assert from 'node:assert/strict';
import { authorize, providerError, redact, json } from './helpers.ts';

test('autorização exige identidade verificada e permissão na organização', async () => {
  const request = new Request('http://local', {headers:{Authorization:'Bearer fixture'}});
  assert.equal(await authorize(request,'loja', async () => null, async () => true), null);
  assert.equal(await authorize(request,'outra', async () => 'ana', async () => false), null);
  assert.equal(await authorize(request,'loja', async () => 'ana', async (user, org) => user==='ana' && org==='loja'), 'ana');
});
test('diagnóstico usa somente metadados seguros', async () => {
  const result = redact({status:429, body:{authorization:'fixture'},message:'fixture'});
  assert.deepEqual(result,{status:429});
  const response = json(providerError(429),503);
  assert.equal(response.status,503);
  assert.deepEqual(await response.json(),{code:'rate_limited',retryable:true});
});
