import {database,encryption,required} from '../_shared/integrations/ml-server.ts';
import {json} from '../_shared/integrations/helpers.ts';
import {authorization,tokenLifecycle,type ShopeeContract,type ShopeeGrant} from './index.ts';
import {CAPABILITIES,type ProviderCapability} from '../_shared/integrations/provider-contract.ts';

const hex=async(value:string)=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),
  byte=>byte.toString(16).padStart(2,'0')).join('');
function settings(){const approved=Deno.env.get('SHOPEE_APPROVED')==='true',writes=Deno.env.get('SHOPEE_WRITES_APPROVED')==='true';
  const requested=(Deno.env.get('SHOPEE_APPROVED_CAPABILITIES')??'catalog.read,orders.read,stock.read,price.read,shipping.read,returns.read,payments.read').split(',').map(value=>value.trim());
  const allowed=requested.filter((value):value is ProviderCapability=>(CAPABILITIES as readonly string[]).includes(value))
    .filter(value=>writes||!value.endsWith('.write')&&!value.startsWith('listing.')&&!value.endsWith('.refund'));
  return {contract:{verifiedAt:required('SHOPEE_CONTRACT_VERIFIED_AT'),host:required('SHOPEE_API_HOST'),
  partnerId:required('SHOPEE_PARTNER_ID'),redirect:required('SHOPEE_REDIRECT_URI'),scopes:required('SHOPEE_SCOPES').split(','),
  contractVersion:'v2',country:'BR'} satisfies ShopeeContract,partnerKey:required('SHOPEE_PARTNER_KEY'),
  approved,capabilities:approved?allowed:[]};}
async function actor(request:Request,org:string,account:string){const token=request.headers.get('authorization');if(!token?.startsWith('Bearer '))return null;
  const response=await fetch(required('SUPABASE_URL')+'/auth/v1/user',{headers:{Authorization:token,apikey:required('SUPABASE_ANON_KEY')}});
  if(!response.ok)return null;const user=await response.json();const db=database();try{const [allowed]=await db`select 1 from organization_members m
    join marketplace_accounts a on(a.organization_id,a.id,a.channel)=(m.organization_id,${account},'Shopee')
    where m.organization_id=${org} and m.user_id=${user.id} and m.role in('member','owner')`;return allowed?String(user.id):null}finally{await db.end()}}
export function serveShopeeOAuth(){Deno.serve(async request=>{const db=database();try{const config=settings(),url=new URL(request.url);
    if(request.method==='GET'){
      const callback=new URL(config.contract.redirect!);if(url.origin!==callback.origin||url.pathname!==callback.pathname)return json({},400);
      if(url.searchParams.getAll('state').length!==1||url.searchParams.getAll('code').length!==1||url.searchParams.getAll('shop_id').length!==1)return json({},400);
      const state=url.searchParams.get('state'),code=url.searchParams.get('code'),shopId=Number(url.searchParams.get('shop_id'));
      if(!state||state.length>256||!code||code.length>2048||!Number.isSafeInteger(shopId)||shopId<=0)return json({},400);
      const [transaction]=await db`select * from shopee_private.consume_state(${await hex(state)})`;if(!transaction)return json({},403);
      const vault=encryption(required('SHOPEE_ENCRYPTION_KEY'));
      const lifecycle=tokenLifecycle(config.contract,config.partnerKey,{save:async(_grant:ShopeeGrant)=>{},remove:async()=>{}},fetch);
      const grant=await lifecycle.exchange(code,shopId);const cipher=await vault.seal(grant,transaction.org+'/'+transaction.account);
      await db.begin(async sql=>{await sql`insert into shopee_private.accounts(org,account,shop_id,actor,cipher,expires_at,approved)
        values(${transaction.org},${transaction.account},${shopId},${transaction.actor},${cipher},${grant.expiresAt},${config.approved})
        on conflict(org,account)do update set shop_id=excluded.shop_id,cipher=excluded.cipher,expires_at=excluded.expires_at,
        approved=excluded.approved,refresh_lock=null`;await sql`update marketplace_accounts set status='connected',capabilities=${config.capabilities}::jsonb
        where organization_id=${transaction.org} and channel='Shopee' and id=${transaction.account}`});
      return json({status:'connected'});
    }
    if(request.method!=='POST')return json({},405);if(Number(request.headers.get('content-length')??0)>16384)return json({},413);
    const raw=await request.text();if(!raw||new TextEncoder().encode(raw).byteLength>16384)return json({},raw?413:400);const body=JSON.parse(raw);
    if(!body||typeof body!=='object'||typeof body.org!=='string'||typeof body.account!=='string'||typeof body.action!=='string')return json({},400);
    const user=await actor(request,body.org,body.account);if(!user)return json({},403);
    if(body.action==='status'){const [row]=await db`select p.status,a.approved,a.expires_at from marketplace_accounts p left join shopee_private.accounts a
      on(a.org,a.account)=(p.organization_id,p.id) where p.organization_id=${body.org} and p.channel='Shopee' and p.id=${body.account}`;
      return json({status:row?.status??'disconnected',configured:config.approved,approved:row?.approved===true,
        capabilities:config.capabilities,expiresAt:row?.expires_at??null})}
    if(body.action==='disconnect'){await db.begin(async sql=>{await sql`delete from shopee_private.accounts where org=${body.org} and account=${body.account}`;
      await sql`update marketplace_accounts set status='disconnected',capabilities='[]'::jsonb,listing_write_enabled=false
      where organization_id=${body.org} and channel='Shopee' and id=${body.account}`});return json({disconnected:true})}
    if(body.action!=='start'||!config.approved)return json({error:'approval_required'},503);
    const auth=await authorization(config.contract,config.partnerKey);await db`insert into shopee_private.oauth_states(state_hash,org,account,actor,expires_at)
      values(${await hex(auth.state)},${body.org},${body.account},${user},now()+interval '10 minutes')`;
    return json({url:auth.url});
  }catch{return json({error:'integration_unavailable'},503)}finally{await db.end()}})}
