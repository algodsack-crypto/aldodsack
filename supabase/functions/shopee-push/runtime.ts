import {database,required} from '../_shared/integrations/ml-server.ts';
import {hmacHex,type ShopeeContract} from '../shopee-oauth/index.ts';
import {receiver} from './index.ts';

const safeEqual=(left:string,right:string)=>{if(left.length!==right.length)return false;let diff=0;for(let i=0;i<left.length;i++)diff|=left.charCodeAt(i)^right.charCodeAt(i);return diff===0};
export function serveShopeePush(){const contract={verifiedAt:required('SHOPEE_CONTRACT_VERIFIED_AT'),host:required('SHOPEE_API_HOST'),
  partnerId:required('SHOPEE_PARTNER_ID'),redirect:required('SHOPEE_REDIRECT_URI'),scopes:required('SHOPEE_SCOPES').split(','),
  contractVersion:'v2',country:'BR'} satisfies ShopeeContract;const key=required('SHOPEE_PARTNER_KEY');
  Deno.serve(receiver(contract,async(request,raw)=>{const supplied=request.headers.get('authorization')?.replace(/^SHA256=/i,'')??'';
    return /^[0-9a-f]{64}$/i.test(supplied)&&safeEqual(supplied.toLowerCase(),await hmacHex(key,request.url+'|'+raw))},
  async(raw,eventId)=>{const payload=JSON.parse(raw),shop=Number(payload.shop_id);if(!Number.isSafeInteger(shop)||shop<=0)return false;
    const db=database();try{return await db.begin(async sql=>{const [account]=await sql`select 1 from shopee_private.accounts where shop_id=${shop} and approved for update`;
      if(!account)return false;const key=JSON.stringify(['push',String(payload.code??''),eventId,payload.data??{}]);
      const [recorded]=await sql`select shopee_private.record_event(${shop},${key}) ok`;return recorded?.ok===true})}finally{await db.end()}}))}
