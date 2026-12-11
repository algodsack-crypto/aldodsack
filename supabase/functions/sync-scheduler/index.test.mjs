import test from 'node:test';
import assert from 'node:assert/strict';
import { authorizeSchedule, healthSchedule, installSchedule, runSchedule } from './index.ts';
import { readFileSync } from 'node:fs';
import { parseConfigFileTextToJson } from 'typescript';

test('scheduler dispatches outbox, schedules reconciliation and invokes server worker',async()=>{
  const calls=[];
  const http=async(url,init)=>{calls.push([url,init]);return new Response(
    url.includes('dispatch_inventory_outbox')?'[]':url.includes('schedule_marketplace_catalog_scans')?'1':
      url.includes('schedule_sync_reconciliation')?'2':url.includes('purge_sync_history')?'0':'{"status":"idle"}',
    {status:200,headers:{'content-type':'application/json'}})};
  const result=await runSchedule({url:'https://project.supabase.co',serviceKey:'service-key',workerKey:'worker-key'},http);
  assert.deepEqual(result,{catalogScans:1,reconciliation:2,processed:0});
  assert.equal(calls.length,5);
  assert.equal(calls[0][1].headers.authorization,'Bearer service-key');
  assert.equal(calls[1][0],'https://project.supabase.co/rest/v1/rpc/schedule_marketplace_catalog_scans');
  assert.deepEqual(JSON.parse(calls[1][1].body),{minimum_age_minutes:15,limit:10});
  assert.equal(calls[4][1].headers.authorization,'Bearer worker-key');
});

test('scheduler disables platform JWT verification but keeps its bearer-key handler',()=>{
  const source=readFileSync('supabase/config.jsonc','utf8');
  const {config,error}=parseConfigFileTextToJson('supabase/config.jsonc',source);
  assert.equal(error,undefined);
  assert.equal(config.functions['sync-scheduler'].verify_jwt,false);
});

test('scheduler installation sends the same generated key through the admin RPC',async()=>{
  const calls=[];
  const http=async(url,init)=>{calls.push([url,init]);return new Response(
    '{"installed":true,"job_name":"aldodsack-sync-scheduler"}',
    {status:200,headers:{'content-type':'application/json'}})};
  const result=await installSchedule({
    url:'https://project.supabase.co',serviceKey:'service-role',schedulerKey:'a'.repeat(64),
  },http);
  assert.equal(result.installed,true);
  assert.equal(calls[0][0],'https://project.supabase.co/rest/v1/rpc/configure_sync_scheduler');
  assert.deepEqual(JSON.parse(calls[0][1].body),{
    project_url:'https://project.supabase.co',scheduler_key:'a'.repeat(64),
  });
  assert.equal(calls[0][1].headers.authorization,'Bearer service-role');
});

test('rotated function accepts the previous database key while the new environment key is pending',async()=>{
  const calls=[];
  const http=async(url,init)=>{calls.push([url,init]);return new Response('true',{
    status:200,headers:{'content-type':'application/json'},
  })};
  assert.equal(await authorizeSchedule({url:'https://project.supabase.co',serviceKey:'service-role',
    schedulerKey:'b'.repeat(64)},'a'.repeat(64),http),true);
  assert.equal(calls[0][0],'https://project.supabase.co/rest/v1/rpc/authorize_sync_scheduler_key');
});

test('scheduler accepts a Vault-backed key when no custom Edge secret is configured',async()=>{
  const calls=[];
  const http=async(url,init)=>{calls.push([url,init]);return new Response('true',{
    status:200,headers:{'content-type':'application/json'},
  })};
  assert.equal(await authorizeSchedule({url:'https://project.supabase.co',serviceKey:'service-role'},
    'a'.repeat(64),http),true);
  assert.equal(calls[0][0],'https://project.supabase.co/rest/v1/rpc/authorize_sync_scheduler_key');
});

test('scheduler performs database maintenance while provider worker credentials are pending',async()=>{
  const calls=[];
  const http=async(url,init)=>{calls.push([url,init]);return new Response(
    url.includes('dispatch_inventory_outbox')?'[]':url.includes('schedule_sync_reconciliation')?'0':'0',
    {status:200,headers:{'content-type':'application/json'}})};
  const result=await runSchedule({url:'https://project.supabase.co',serviceKey:'service-key'},http);
  assert.deepEqual(result,{catalogScans:0,reconciliation:0,processed:0,providerWorkerConfigured:false});
  assert.equal(calls.length,4);
});

test('request handler does not require a duplicate scheduler secret outside Vault',()=>{
  const source=readFileSync('supabase/functions/sync-scheduler/index.ts','utf8');
  assert.doesNotMatch(source,/if\(!schedulerKey\)return json\(\{error:'scheduler_unconfigured'\},503\)/);
  assert.match(source,/workerKey:workerKey\?\?candidate/);
});

test('rotation health requires the new key in Vault and an installed cron',async()=>{
  const responses=['true','{"installed":true,"job_name":"aldodsack-sync-scheduler","missing":[]}'];
  const http=async()=>new Response(responses.shift(),{status:200,headers:{'content-type':'application/json'}});
  assert.deepEqual(await healthSchedule({url:'https://project.supabase.co',serviceKey:'service-role'},
    'b'.repeat(64),http),{installed:true,job_name:'aldodsack-sync-scheduler',missing:[]});
});

test('backend deployment delegates failure-safe rotation after migrations without logging a key',()=>{
  const script=readFileSync('scripts/deploy-backend.sh','utf8');
  assert.match(script,/db push[\s\S]*rotate-sync-scheduler[.]sh/);
  assert.doesNotMatch(script,/echo .*SYNC_SCHEDULER_KEY|set -x/);
});
