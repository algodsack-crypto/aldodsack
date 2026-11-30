import test from 'node:test';
import assert from 'node:assert/strict';
import { generateKeyPairSync, sign } from 'node:crypto';

const b64url=value=>Buffer.from(typeof value==='string'?value:JSON.stringify(value)).toString('base64url');

test('GitHub OIDC verification accepts only the production release workflow on main',async()=>{
  const {verifyGitHubOidc}=await import('./index.ts');
  const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
  const header={alg:'RS256',kid:'release-test',typ:'JWT'},now=Math.floor(Date.now()/1000);
  const claims={iss:'https://token.actions.githubusercontent.com',aud:'aldodsack-release',exp:now+300,nbf:now-5,
    repository:'algodsack-crypto/aldodsack',ref:'refs/heads/main',event_name:'workflow_dispatch',
    workflow_ref:'algodsack-crypto/aldodsack/.github/workflows/release-windows.yml@refs/heads/main'};
  const input=`${b64url(header)}.${b64url(claims)}`;
  const token=`${input}.${sign('RSA-SHA256',Buffer.from(input),privateKey).toString('base64url')}`;
  const jwk=publicKey.export({format:'jwk'});jwk.kid='release-test';jwk.alg='RS256';jwk.use='sig';
  const http=async()=>Response.json({keys:[jwk]});
  assert.equal((await verifyGitHubOidc(token,http,now)).repository,'algodsack-crypto/aldodsack');
  const wrongClaims={...claims,ref:'refs/heads/feature'};
  const wrongInput=`${b64url(header)}.${b64url(wrongClaims)}`;
  const wrong=`${wrongInput}.${sign('RSA-SHA256',Buffer.from(wrongInput),privateKey).toString('base64url')}`;
  await assert.rejects(verifyGitHubOidc(wrong,http,now),/oidc_claims/);
});

test('release broker never accepts unsigned or expired tokens',async()=>{
  const {verifyGitHubOidc}=await import('./index.ts');
  await assert.rejects(verifyGitHubOidc('a.b.c',async()=>Response.json({keys:[]}),1),/oidc_/);
});

test('release broker configuration keeps Supabase JWT verification disabled for GitHub OIDC',async()=>{
  const {readFile}=await import('node:fs/promises');
  const config=JSON.parse((await readFile(new URL('../../config.jsonc',import.meta.url),'utf8'))
    .replace(/^\s*\/\/.*$/gm,''));
  assert.equal(config.functions['release-broker'].verify_jwt,false);
});

test('release broker exposes only readiness on its public health route',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('./index.ts',import.meta.url),'utf8');
  assert.match(source,/request\.method==='GET'&&path==='health'/);
  assert.match(source,/json\(\{ready:true\}\)/);
  assert.doesNotMatch(source,/json\(\{ready:true,[^}]*private_key/);
});

test('release promotion is protected by the same GitHub OIDC verification',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('./index.ts',import.meta.url),'utf8');
  assert.match(source,/\['secrets','promote'\]\.includes/);
  assert.match(source,/if\(path==='promote'\)/);
  assert.match(source,/verifyGitHubOidc\(token\)[\s\S]*if\(path==='promote'\)/);
  assert.match(source,/public\.promote_desktop_release/);
});

test('release broker supplies the public client key without committing it to GitHub',async()=>{
  const {readFile}=await import('node:fs/promises');
  const source=await readFile(new URL('./index.ts',import.meta.url),'utf8');
  assert.match(source,/SUPABASE_PUBLISHABLE_KEYS/);
  assert.match(source,/publishable_key:publishableKey/);
  assert.doesNotMatch(source,/sb_publishable_[A-Za-z0-9_-]+/);
});
