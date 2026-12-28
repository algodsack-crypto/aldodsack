import type { Database } from '../_shared/integrations/ml-server.ts';

export type Invoice = { id?:number|string; site_id?:string; status?:string; invoice_number?:number; invoice_series?:string;
  attributes?:{invoice_key?:string;danfe_location?:string;xml_location?:string}; errors?:Array<{code?:string;description?:string}> };
export type Group={key:string;ids:string[]};
export type Scope={db:Database;org:string;account:string};
export const safeInvoice = (value:Invoice)=>({status:value.status??'unknown',id:String(value.id??''),number:value.invoice_number??null,
  series:value.invoice_series??null,key:value.attributes?.invoice_key??null,
  error:value.errors?.map(item=>item.description??item.code??'Erro fiscal').join('; ')||null});

export function temporaryFailure(invoice:Invoice){
  return ['failed','error'].includes(invoice.status??'')||
    (invoice.status==='rejected'&&invoice.errors?.some(e=>/^(service_unavailable|temporarily_unavailable|internal_error|timeout|108|109)$/i.test(e.code??'')));
}

export async function issue(scope:Scope,group:Group,post:(ids:number[])=>Promise<Response>,cycle:string|null=null,expected=0){
  const {db,org,account}=scope;
  const [reserved]=await db`select * from ml_private.reserve_invoice_attempts(
    ${org},${account},${group.key},${db.json(group.ids)},${cycle},${expected})`;
  if(!reserved)return {orders:group.ids,error:'Emissão anterior em análise, lote completo ou ciclo encerrado. Confira a nota no Mercado Livre.'};
  const generation=reserved.generation;
  async function finish(status:string,code:string|null,id:string|null,monitor:boolean){
    await db`update ml_private.invoice_attempts set status=${status},error_code=${code},invoice_id=${id},updated_at=now(),
      next_check=case when ${monitor} then now()+interval '4 minutes' else null end
      where org=${org} and account=${account} and group_key=${group.key} and generation=${generation} and status='started'`;
  }
  try{
    const response=await post(group.ids.map(Number));
    if(!response.ok){
      const code=String(response.status);
      // A timeout or conflict is not proof that ML refused the submission.
      const refused=response.status>=400&&response.status<500&&![408,409,425].includes(response.status);
      await finish(refused?'rejected':'review',code,null,!refused||response.status===429);
      return {orders:group.ids,reserved:true,error:response.status===403
        ?'Mercado Livre negou acesso à emissão fiscal (HTTP 403). Confira a autorização da aplicação.'
        :response.status===401?'Autorização expirada no Mercado Livre. Reconecte a conta.'
        :refused?'Mercado Livre recusou a emissão (HTTP '+code+'). Confira os dados fiscais.'
        :'Resposta incerta. Confira a nota no Mercado Livre antes de tentar novamente.'};
    }
    const invoice=await response.json() as Invoice;
    if(!invoice?.id)throw Error('missing_invoice_id');
    await finish('confirmed',null,String(invoice.id),invoice.status!=='authorized');
    return {orders:group.ids,reserved:true,invoice:safeInvoice(invoice),source:'created'};
  }catch{
    await finish('review','uncertain',null,true);
    return {orders:group.ids,reserved:true,error:'Resposta incerta. Confira a nota no Mercado Livre antes de tentar novamente.'};
  }
}
