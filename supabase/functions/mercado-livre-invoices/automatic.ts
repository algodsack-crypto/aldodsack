import { mapInBatches,existingInvoiceState } from './groups.ts';
import { issue,temporaryFailure,type Group,type Scope,type Invoice } from './issuance.ts';

type Candidate=Group & {generation:number;invoice_id:string|null;error_code:string|null};
type Provider={
  orderFor:(id:string)=>Promise<{status:string;pack_id?:number|null;shipping?:{id:number|null}}>;
  shipmentFor:(id:string)=>Promise<{shipmentStatus:string|null;shipmentSubstatus:string|null;logisticType:string}|null>;
  invoiceFor:(id:string)=>Promise<Invoice|null>;
  packFor:(id:string)=>Promise<string[]>;
  post:(ids:number[])=>Promise<Response>;
};
const valid=(id:string)=>/^[1-9]\d*$/.test(id)&&Number.isSafeInteger(Number(id));
const final=(invoice:Invoice)=>['authorized','cancelled','rejected','denied'].includes(invoice.status??'');

// A lost POST response or a temporary 404 is never permission to issue again.
// Only a matching, explicitly failed document can reopen a submitted attempt.
export async function reconcile(scope:Scope,group:Candidate,lookup:Provider['invoiceFor']){
  const {db,org,account}=scope;
  const found=await mapInBatches(group.ids,4,lookup);
  const invoice=found[0];
  if(!invoice?.id||existingInvoiceState(found)!=='complete'||found.some(row=>row?.status!==invoice.status))return;
  // A retry whose response was lost may still expose the previous failed
  // invoice. Never use that older failure to release a newer submission.
  if(group.generation>1&&!group.invoice_id&&temporaryFailure(invoice))return;
  const retry=(group.invoice_id===String(invoice.id)||(!group.invoice_id&&group.generation===1))&&
    found.every(row=>row&&temporaryFailure(row));
  await db`update ml_private.invoice_attempts set status=${retry?'rejected':'confirmed'},
    invoice_id=${String(invoice.id)},error_code=${retry?'temporary':null},
    next_check=case when ${retry} then now() when ${final(invoice)} then null else now()+interval '4 minutes' end
    where org=${org} and account=${account} and group_key=${group.key} and generation=${group.generation}
      and status in ('started','review','confirmed')`;
}

async function eligible(group:Candidate,ml:Provider){
  const pack=group.key.startsWith('pack:')?group.key.slice(5):null;
  if(!group.ids.length||!group.ids.every(valid)||new Set(group.ids).size!==group.ids.length)return false;
  if(pack!==null){
    if(!valid(pack))return false;
    const members=await ml.packFor(pack);
    if(members.length!==group.ids.length||!group.ids.every(id=>members.includes(id)))return false;
  }else if(group.ids.length!==1||group.key!=='order:'+group.ids[0])return false;
  const orders=await mapInBatches(group.ids,4,ml.orderFor);
  if(orders.some(order=>order.status!=='paid'||(order.pack_id==null?null:String(order.pack_id))!==pack))return false;
  const shipments=new Set(orders.map(order=>String(order.shipping?.id??'')));
  if(shipments.size!==1)return false;
  const shipment=[...shipments][0];
  if(!valid(shipment))return false;
  const state=await ml.shipmentFor(shipment);
  return state?.shipmentStatus==='ready_to_ship'&&state.shipmentSubstatus==='invoice_pending'&&
    !!state.logisticType&&state.logisticType!=='fulfillment';
}

export async function runAutomatic(scope:Scope,cycle:string,ml:Provider){
  const {db,org,account}=scope;
  const deadline=Date.now()+105000;
  const stats={checked:0,submitted:0,accepted:0,skipped:0,errors:0};
  // Polling consumes no issuance capacity. Rotate unresolved attempts so a
  // slow document cannot prevent the following batch from being submitted.
  const pending=await db`select group_key as key,order_ids as ids,generation,invoice_id,error_code
    from ml_private.invoice_attempts where org=${org} and account=${account}
      and status in ('started','review','confirmed') and next_check<=now()
    order by next_check limit 50` as unknown as Candidate[];
  const candidates=await db`select * from ml_private.invoice_candidates(${org},${account})` as unknown as Candidate[];
  const cooldown:{key:string;minutes:number}[]=[];
  async function check(group:Candidate){
    stats.checked++;
    try{
      if(!await eligible(group,ml)){
        cooldown.push({key:group.key,minutes:4});
        stats.skipped++;return;
      }
      const found=await mapInBatches(group.ids,4,ml.invoiceFor);
      const state=existingInvoiceState(found);
      const failed=state==='complete'&&group.error_code==='temporary'&&group.invoice_id&&
        found.every(row=>row&&String(row.id)===group.invoice_id&&temporaryFailure(row));
      if(!failed&&(state!=='none'||group.error_code==='temporary')){
        // Persist a document already observed even if a subsequent GET lags.
        const invoice=found[0];
        if(state==='complete'&&invoice?.id){
          await db`insert into ml_private.invoice_attempts(org,account,group_key,order_ids,status,invoice_id,next_check)
            values(${org},${account},${group.key},${db.json(group.ids)},'confirmed',${String(invoice.id)},
              case when ${final(invoice)} then null else now()+interval '4 minutes' end)
            on conflict(org,account,group_key) do update set status='confirmed',invoice_id=excluded.invoice_id,
              next_check=excluded.next_check,error_code=null
              where ml_private.invoice_attempts.status='rejected' and ml_private.invoice_attempts.generation=${group.generation}`;
        }
        if(state!=='complete')cooldown.push({key:group.key,minutes:4});
        stats.skipped++;return;
      }
      if(Date.now()>deadline||stats.submitted+group.ids.length>50)return;
      const result=await issue(scope,group,ml.post,cycle,group.generation);
      if(result.reserved)stats.submitted+=group.ids.length;
      if(result.source==='created')stats.accepted+=group.ids.length;
      else if(result.reserved)stats.errors++;
    }catch{cooldown.push({key:group.key,minutes:4});stats.errors++}
  }
  // Check up to five groups in parallel. The DB enforces the quota atomically.
  async function send(){
    for(let i=0;i<candidates.length&&stats.submitted<50&&Date.now()<deadline;){
      let room=50-stats.submitted;
      const batch:Candidate[]=[];
      while(i<candidates.length&&batch.length<5&&room>0){
        const group=candidates[i];
        if(group.ids.length>room&&batch.length)break;
        i++;
        if(group.ids.length>room)continue;
        batch.push(group);room-=group.ids.length;
      }
      await Promise.all(batch.map(check));
    }
    if(cooldown.length)await db`insert into ml_private.invoice_checks(org,account,group_key,check_after)
      select ${org},${account},x.key,now()+make_interval(mins=>x.minutes)
      from jsonb_to_recordset(${db.json(cooldown)}::jsonb) as x(key text,minutes int)
      on conflict(org,account,group_key) do update set checked_at=now(),check_after=excluded.check_after`;
  }
  await Promise.all([send(),mapInBatches(pending,3,async group=>{
    if(Date.now()>deadline)return;
    try{
      await db`update ml_private.invoice_attempts set next_check=now()+interval '4 minutes'
        where org=${org} and account=${account} and group_key=${group.key} and generation=${group.generation}
        and next_check<=now()`;
      await reconcile(scope,group,ml.invoiceFor);
    }catch{cooldown.push({key:group.key,minutes:4});stats.errors++}
  })]);
  return stats;
}
