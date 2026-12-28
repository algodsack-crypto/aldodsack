import { test } from 'node:test';
import { deepStrictEqual } from 'node:assert';
import { runAutomatic } from './automatic.ts';

const candidate=id=>({key:'order:'+id,ids:[id],generation:0,invoice_id:null,error_code:null});
const order=id=>({id:Number(id),status:'paid',shipping:{id:Number(id)+100},pack_id:null});
const shipment={shipmentStatus:'ready_to_ship',shipmentSubstatus:'invoice_pending',logisticType:'drop_off'};
const pack={...candidate('11'),key:'pack:42',ids:['11','12']};
const packedOrder=async id=>({...order(id),shipping:{id:111},pack_id:42});

async function postsFor(candidates,{blocked=false,...overrides}={}){
  const posts=[];
  const db=async strings=>{
    const sql=strings.join('?').toLowerCase();
    if(sql.includes('from ml_private.invoice_candidates'))return candidates;
    if(sql.includes('from ml_private.invoice_attempts'))return [];
    if(sql.includes('reserve_invoice_attempts'))return blocked?[]:[{generation:1}];
    return [];
  };
  db.json=JSON.stringify;
  await runAutomatic({db,org:'org',account:'account'},'cycle',{
    orderFor:async id=>order(id),
    shipmentFor:async()=>shipment,
    invoiceFor:async()=>null,
    packFor:async()=>['11','12'],
    post:async ids=>{
      posts.push(ids);
      return Response.json({id:101,status:'pending'});
    },
    ...overrides,
  });
  return posts;
}

test('limita o ciclo a 50 pedidos entre 51 aptos',async()=>{
  const ids=Array.from({length:51},(_,i)=>i+11);
  const posts=await postsFor(ids.map(id=>candidate(String(id))));
  deepStrictEqual(posts.sort(([a],[b])=>a-b),ids.slice(0,50).map(id=>[id]));
});

test('emite o carrinho inteiro em um único POST',async()=>{
  deepStrictEqual(await postsFor([pack],{orderFor:packedOrder}),[[11,12]]);
});

test('não emite quando falta um pedido do carrinho na seleção',async()=>{
  deepStrictEqual(await postsFor([{...pack,ids:['11']}],{orderFor:packedOrder}),[]);
});

for(const [reason,overrides] of [
  ['envio Full',{shipmentFor:async()=>({...shipment,logisticType:'fulfillment'})}],
  ['envio aguardando liberação',{shipmentFor:async()=>({...shipment,shipmentSubstatus:'buffered',labelAt:'2099-01-01T00:00:00Z'})}],
  ['pedido cancelado',{orderFor:async id=>({...order(id),status:'cancelled'})}],
  ['envio cancelado',{shipmentFor:async()=>({...shipment,shipmentStatus:'cancelled'})}],
  ['nota já em processamento',{invoiceFor:async()=>({id:100,status:'pending'})}],
  ['reserva concorrente',{blocked:true}],
]){
  test('não emite com '+reason,async()=>{
    deepStrictEqual(await postsFor([candidate('11')],overrides),[]);
  });
}

test('falha ao consultar uma nota não bloqueia os demais pedidos nem o lote seguinte',async()=>{
  const posts=await postsFor(['11','12','13','14','15','16'].map(candidate),{
    invoiceFor:async id=>{
      if(id==='11')throw Error('invoice_lookup_failed');
      return null;
    },
  });
  deepStrictEqual(posts.sort(([a],[b])=>a-b),[[12],[13],[14],[15],[16]]);
});

test('apenas falha explícita do mesmo documento libera nova solicitação',async()=>{
  const retry={...candidate('11'),generation:1,error_code:'temporary',invoice_id:'101'};
  for(const invoice of [null,{id:101,status:'pending'},{id:101,status:'authorized'},{id:102,status:'failed'},{id:101,status:'rejected'}]){
    deepStrictEqual(await postsFor([retry],{invoiceFor:async()=>invoice}),[]);
  }
  deepStrictEqual(await postsFor([retry],{invoiceFor:async()=>({id:101,status:'failed'})}),[[11]]);
});

test('50 pedidos com limite de requisições voltam no ciclo seguinte sem incluir outros 50',async()=>{
  const rows=Array.from({length:50},(_,i)=>({...candidate(String(101+i)),generation:1,error_code:'429'}));
  const posts=await postsFor([...rows,candidate('151')]);
  deepStrictEqual(posts.map(([id])=>id).sort((a,b)=>a-b),rows.map(row=>Number(row.ids[0])));
});

test('três ciclos de consulta não reenviam pedidos enquanto o ML gera a nota',async()=>{
  let posts=0,checks=0;
  const db=Object.assign(async strings=>strings.join('?').includes('from ml_private.invoice_attempts')?
    [{...candidate('11'),generation:1,invoice_id:'101'}]:[],{json:JSON.stringify});
  for(const state of [null,'pending','pending','authorized']){
    await runAutomatic({db,org:'org',account:'account'},'cycle',{
      invoiceFor:async()=>{checks++;return state?{id:101,status:state}:null},post:async()=>{posts++}
    });
  }
  deepStrictEqual([checks,posts],[4,0]);
});

test('timeout, conflito, resposta inválida ou 503 não liberam uma segunda emissão',async()=>{
  const {issue}=await import('./issuance.ts');
  for(const [status,expected] of [[408,'review'],[409,'review'],[503,'review'],[429,'rejected'],[200,'review'],[0,'review']]){
    const updates=[];
    const db=Object.assign(async (sql,...args)=>{
      if(sql.join('?').includes('reserve_invoice_attempts'))return [{generation:2}];
      updates.push([args[0],args[3]]);
    },{json:JSON.stringify});
    await issue({db,org:'org',account:'account'},candidate('11'),async()=>{
      if(!status)throw Error('network');
      return Response.json({},{status});
    },'cycle');
    deepStrictEqual(updates,[[expected,true]]);
  }
});

test('não libera uma geração nova com a falha antiga nem com um 404 tardio',async()=>{
  const {reconcile}=await import('./automatic.ts');
  const updates=[];
  const db=async (_sql,...args)=>{updates.push(args[0])};
  const scope={db,org:'org',account:'account'};
  const group={...candidate('11'),generation:2};
  await reconcile(scope,group,async()=>null);
  await reconcile(scope,group,async()=>({status:'failed',id:1}));
  deepStrictEqual(updates,[]);
  await reconcile(scope,{...group,invoice_id:'2'},async()=>({status:'failed',id:2}));
  deepStrictEqual(updates,['rejected']);
});
