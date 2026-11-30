const issuer='https://token.actions.githubusercontent.com';
const jwksUrl='https://token.actions.githubusercontent.com/.well-known/jwks';
const audience='aldodsack-release';
const repository='algodsack-crypto/aldodsack';
const workflowRef='algodsack-crypto/aldodsack/.github/workflows/release-windows.yml@refs/heads/main';

type Claims={iss?:string;aud?:string|string[];exp?:number;nbf?:number;repository?:string;ref?:string;
  event_name?:string;workflow_ref?:string};

function bytes(value:string){
  const normalized=value.replace(/-/g,'+').replace(/_/g,'/').padEnd(Math.ceil(value.length/4)*4,'=');
  return Uint8Array.from(atob(normalized),character=>character.charCodeAt(0));
}
function object(value:string){return JSON.parse(new TextDecoder().decode(bytes(value))) as Record<string,unknown>}

export async function verifyGitHubOidc(token:string,http:typeof fetch=fetch,now=Math.floor(Date.now()/1000)){
  try{
    const parts=token.split('.');if(parts.length!==3)throw Error('parts');
    const header=object(parts[0]) as {alg?:string;kid?:string};
    const claims=object(parts[1]) as Claims;
    if(header.alg!=='RS256'||!header.kid)throw Error('header');
    const response=await http(jwksUrl,{redirect:'error'});if(!response.ok)throw Error('jwks');
    const data=await response.json() as {keys?:JsonWebKey[]};
    const jwk=data.keys?.find(key=>(key as JsonWebKey&{kid?:string}).kid===header.kid);
    if(!jwk)throw Error('key');
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    const valid=await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,bytes(parts[2]),
      new TextEncoder().encode(`${parts[0]}.${parts[1]}`));
    if(!valid)throw Error('signature');
    const acceptedAudience=claims.aud===audience||Array.isArray(claims.aud)&&claims.aud.includes(audience);
    if(claims.iss!==issuer||!acceptedAudience||!claims.exp||claims.exp<=now||claims.nbf!=null&&claims.nbf>now+30||
      claims.repository!==repository||claims.ref!=='refs/heads/main'||claims.workflow_ref!==workflowRef||
      !['push','workflow_dispatch'].includes(claims.event_name??''))throw Error('claims');
    return claims as Required<Pick<Claims,'repository'|'ref'|'workflow_ref'|'event_name'>> & Claims;
  }catch{throw Error('oidc_claims')}
}

function json(value:unknown,status=200){return Response.json(value,{status,headers:{'cache-control':'no-store'}})}

async function loadReleaseConfig(){
  const databaseUrl=Deno.env.get('SUPABASE_DB_URL');
  const legacyServiceKey=Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const serviceKeys=Deno.env.get('SUPABASE_SECRET_KEYS');
  const serviceKey=legacyServiceKey||(serviceKeys?JSON.parse(serviceKeys).default:'');
  const legacyPublishableKey=Deno.env.get('SUPABASE_ANON_KEY');
  const publishableKeys=Deno.env.get('SUPABASE_PUBLISHABLE_KEYS');
  const publishableKey=legacyPublishableKey||(publishableKeys?JSON.parse(publishableKeys).default:'');
  if(!databaseUrl||!serviceKey||!publishableKey)throw Error('release_broker_unconfigured');
  const postgres=(await import('npm:postgres@3.4.7')).default;
  const db=postgres(databaseUrl,{prepare:false,max:1,onnotice:()=>{}});
  try{
    const [scheduler]=await db`select public.sync_scheduler_status() as status`;
    if(!scheduler?.status?.installed)throw Error('production_backend_unready');
    const rows=await db`select name,decrypted_secret from vault.decrypted_secrets
      where name in ('tauri_signing_private_key_b64','tauri_signing_private_key_password')`;
    const secrets=Object.fromEntries(rows.map(row=>[row.name,row.decrypted_secret]));
    if(!secrets.tauri_signing_private_key_b64||!secrets.tauri_signing_private_key_password)
      throw Error('release_signing_unconfigured');
    return {private_key_b64:secrets.tauri_signing_private_key_b64,
      private_key_password:secrets.tauri_signing_private_key_password,service_role_key:serviceKey,
      publishable_key:publishableKey};
  }finally{await db.end()}
}

async function promoteRelease(request:Request){
  const databaseUrl=Deno.env.get('SUPABASE_DB_URL');
  if(!databaseUrl)throw Error('release_broker_unconfigured');
  const length=Number(request.headers.get('content-length')??'0');
  if(!Number.isFinite(length)||length>20000)throw Error('invalid_release');
  const value=await request.json() as Record<string,unknown>;
  const version=String(value.p_version??''),channel=String(value.p_channel??''),arch=String(value.p_arch??'');
  const signature=String(value.p_signature??''),artifactPath=String(value.p_artifact_path??'');
  const minimum=String(value.p_minimum_version??''),notes=String(value.p_notes??'');
  if(!/^\d+\.\d+\.\d+$/.test(version)||!/^\d+\.\d+\.\d+$/.test(minimum)||
    !['stable','beta'].includes(channel)||!['x86_64','aarch64'].includes(arch)||
    typeof value.p_mandatory!=='boolean'||!signature||signature.length>5000||!artifactPath||artifactPath.length>500||
    notes.length>5000)throw Error('invalid_release');
  const postgres=(await import('npm:postgres@3.4.7')).default;
  const db=postgres(databaseUrl,{prepare:false,max:1,onnotice:()=>{}});
  try{await db`select public.promote_desktop_release(${version},${channel},${arch},${signature},
    ${artifactPath},${minimum},${value.p_mandatory},${notes})`}finally{await db.end()}
}

export function serveReleaseBroker(){Deno.serve(async request=>{
  const path=new URL(request.url).pathname.split('/').pop();
  if(request.method==='GET'&&path==='health'){
    try{await loadReleaseConfig();return json({ready:true})}catch{return json({ready:false},503)}
  }
  if(request.method!=='POST'||!['secrets','promote'].includes(path??''))return json({},404);
  const token=request.headers.get('authorization')?.match(/^Bearer ([A-Za-z0-9_.-]+)$/)?.[1]??'';
  try{await verifyGitHubOidc(token)}catch{return json({},403)}
  if(path==='promote'){
    try{await promoteRelease(request);return new Response(null,{status:204})}
    catch{return json({error:'release_promotion_failed'},400)}
  }
  try{return json(await loadReleaseConfig())}catch{return json({error:'release_broker_unavailable'},503)}
})}
if(import.meta.main)serveReleaseBroker();
