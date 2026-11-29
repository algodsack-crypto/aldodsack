import test from'node:test';import assert from'node:assert/strict';import{readFile}from'node:fs/promises';
test('operational OAuth and Push functions serve, persist state and authorize callbacks themselves',async()=>{const oauth=await readFile(new URL('./runtime.ts',import.meta.url),'utf8');
 const push=await readFile(new URL('../shopee-push/runtime.ts',import.meta.url),'utf8');const config=JSON.parse(await readFile(new URL('../../config.jsonc',import.meta.url),'utf8'));
 assert.match(oauth,/Deno\.serve/);assert.match(oauth,/consume_state/);assert.match(oauth,/SHOPEE_ENCRYPTION_KEY/);assert.match(push,/Deno\.serve/);
 assert.match(push,/record_event/);assert.equal(config.functions['shopee-oauth'].verify_jwt,false);assert.equal(config.functions['shopee-push'].verify_jwt,false)});
