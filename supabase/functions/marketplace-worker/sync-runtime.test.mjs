import test from 'node:test';
import assert from 'node:assert/strict';

import { classifySyncError, computeRetryDelay, decideReconciliationAction, executeConvergentWrite, processSyncJobs } from './sync-runtime.ts';

test('Mercado Livre divergence always writes the central ERP stock even when the marketplace changed later', () => {
  assert.equal(decideReconciliationAction({ desiredQuantity: 8, observedQuantity: 11,
    sourceUpdatedAt: '2026-12-09T10:00:00Z', externalUpdatedAt: '2026-12-09T10:05:00Z' }), 'write_central');
});

test('429 respects provider hint and adds bounded jitter', () => {
  assert.equal(computeRetryDelay(3, 45, () => 0.5), 45_500);
  assert.equal(computeRetryDelay(20, null, () => 1), 3_600_000);
});

test('classifies authorization and invalid payload as permanent', () => {
  assert.deepEqual(classifySyncError({ status: 401 }), { outcome: 'dead_letter', code: 'authorization' });
  assert.deepEqual(classifySyncError({ message: 'invalid_quantity' }), { outcome: 'dead_letter', code: 'invalid_request' });
  assert.deepEqual(classifySyncError({ message: 'unmapped_location' }), { outcome: 'dead_letter', code: 'invalid_request' });
  assert.deepEqual(classifySyncError({ message: 'unsupported_stock' }), { outcome: 'dead_letter', code: 'unsupported_stock' });
  assert.deepEqual(classifySyncError({ status: 429, retryAfter: 30 }), { outcome: 'retry', code: 'rate_limited', retryAfter: 30 });
});

test('processes partial provider failures without stopping successful jobs', async () => {
  const finished = [];
  const jobs = [{ id: 'ok' }, { id: 'limited' }, { id: 'bad' }];
  await processSyncJobs(jobs, async job => {
    if (job.id === 'limited') throw Object.assign(Error('rate'), { status: 429, retryAfter: 10 });
    if (job.id === 'bad') throw Object.assign(Error('invalid_quantity'), { message: 'invalid_quantity' });
    return { providerVersion: 'v2', observedQuantity: 8 };
  }, async (job, result) => finished.push([job.id, result]));
  assert.equal(finished.length, 3);
  assert.equal(finished[0][1].outcome, 'confirmed');
  assert.equal(finished[1][1].outcome, 'retry');
  assert.equal(finished[2][1].outcome, 'dead_letter');
});

test('stale jobs are superseded before a provider write', async () => {
  let writes = 0;
  const finished = [];
  await processSyncJobs([{ id: 'old', stale: true }], async () => { writes++; return {}; },
    async (job, result) => finished.push([job.id, result]));
  assert.equal(writes, 0);
  assert.equal(finished[0][1].outcome, 'superseded');
});

test('an old write finishing last queues and executes the latest compensating write',async()=>{
  let central={version:1,quantity:4};let marketplace=0;const compensation=[];
  let releaseOld;const oldPaused=new Promise(resolve=>{releaseOld=resolve});let oldStarted;
  const started=new Promise(resolve=>{oldStarted=resolve});
  const guard=async(job,phase)=>{
    if(phase==='before')return {allowed:job.version===central.version,sourceVersion:central.version,desiredQuantity:central.quantity};
    const allowed=job.version===central.version;
    if(!allowed)compensation.push({...central,id:'compensation'});
    return {allowed,sourceVersion:central.version,desiredQuantity:central.quantity};
  };
  const write=async(job,prepared)=>{if(job.id==='old'){oldStarted();await oldPaused}marketplace=prepared.desiredQuantity;
    return {observedQuantity:marketplace}};
  const finish=async()=>{};
  const old=executeConvergentWrite({id:'old',version:1},guard,write,finish);
  await started;central={version:2,quantity:9};
  await executeConvergentWrite({id:'new',version:2},guard,write,finish);
  releaseOld();assert.equal(await old,'compensating');
  assert.equal(marketplace,4);
  assert.equal(compensation.length,1);
  await executeConvergentWrite(compensation.shift(),guard,write,finish);
  assert.equal(marketplace,9);
});
