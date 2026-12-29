import { test } from 'node:test';
import { deepStrictEqual, strictEqual } from 'node:assert';
import { registerHooks } from 'node:module';

// Run the actual handler with a local SQL stub and no network.
let handler;
globalThis.Deno={serve(callback){handler=callback}};
const hooks=registerHooks({load(url,context,next){
  if(!url.endsWith('/integrations/ml-server.ts'))return next(url,context);
  return {format:'module',shortCircuit:true,source:`
    export const required=()=>'https://auth.invalid';
    export const database=()=>globalThis.fakeDatabase;
    export const encryption=()=>({open:async()=>({access_token:'test'})});
  `};
}});
await import('./index.ts');
hooks.deregister();

const id='00000000-0000-0000-0000-000000000001';
const secondId='00000000-0000-0000-0000-000000000002';
const cached={shipment_id:'55',dispatch_at:'2026-12-22T21:00:00.000Z',label_available_at:'2026-12-22T13:00:00.000Z',
  shipment_status:'delivered',shipment_substatus:'picked_up',logistic_type:'drop_off',
  checked_at:new Date().toISOString(),sla_checked_at:new Date().toISOString(),remote_order_status:'paid'};
async function invoke(action,{local={},remote={},shipment={},sla={},force,pack,extra={},allowed=true,label,secondShipment}={}){
  const paths=[],writes=[],searches=[],labels=[];
  const db=async (sql,...params)=>{
    const query=sql.join('?');
    if(query.includes('from organization_members'))return allowed?[{}]:[];
    if(query.includes('from jsonb_to_recordset')){
      const rows=JSON.parse(params[1]);
      return extra.paired?rows.map(r=>({order_id:r.id,product_key:'sku:'+r.sku+':variant',quantity:r.quantity})):rows;
    }
    if(query.includes('from public.orders')){
      const row={id,marketplace_account_id:'account',external_order_id:'11',
        source:'order',status:'paid',snapshot_kind:'order',snapshot_shipment_id:null,agenda:null,...local};
      return secondShipment?[row,{...row,id:secondId,external_order_id:'13'}]:[row];
    }
    if(query.includes('integration_provider_configurations'))return [{decrypted_secret:JSON.stringify({
      clientId:'test',clientSecret:'test',redirect:'https://test.invalid',encryptionKey:'test'})}];
    if(query.includes('from ml_private.accounts'))return [{account:id,seller:12,expires_at:Date.now()+3600000}];
    if(query.includes('insert into ml_private.fiscal_')||query.includes('insert into ml_private.snapshots')){writes.push({query,params});return [{}]}
    if(query.includes('invoice_attempts'))return [{status:'started'}];
    throw Error('unexpected SQL: '+query);
  };
  globalThis.fakeDatabase=Object.assign(db,{end:async()=>{},json:JSON.stringify});
  globalThis.fetch=async (url,options)=>{
    const {pathname:path,searchParams}=new URL(url);
    if(path==='/auth/v1/user')return Response.json({id});
    paths.push(path);
    if(path==='/orders/search'){
      searches.push(Object.fromEntries(searchParams));
      return Response.json({paging:{offset:0,total:1,limit:50},
        results:[{seller:{id:12},id:11,status:'cancelled',shipping:{id:55},date_created:searchParams.get('order.date_created.to')}]});
    }
    if(path==='/orders/11')return Response.json({id:11,seller:{id:12},status:'paid',shipping:{id:55},...remote});
    if(path==='/orders/13')return Response.json({id:13,seller:{id:12},status:'paid',shipping:{id:secondShipment}});
    if(path==='/shipments/56')return Response.json({id:56,sender_id:12,...shipment});
    if(path==='/shipments/55')return shipment instanceof Response?shipment:Response.json({id:55,sender_id:12,...shipment});
    if(path==='/shipments/55/sla')return sla instanceof Response?sla:Response.json(sla);
    if(path==='/packs/42')return Response.json(pack);
    if(path==='/users/12/invoices/orders/11')return new Response(null,{status:404});
    if(path==='/users/12/invoices/orders')return Response.json({id:101});
    if(path==='/shipment_labels'){
      labels.push({method:options.method,...Object.fromEntries(searchParams)});
      return label?label(searchParams.get('response_type')):new Response('%PDF-1.4');
    }
    throw Error('unexpected URL: '+url);
  };
  const token=btoa(JSON.stringify({sub:id,session_id:'test'}));
  const response=await handler(new Request('https://local.invalid',{method:'POST',headers:{authorization:'Bearer a.'+token+'.b'},
    body:JSON.stringify({org:id,action,orderIds:[id],force,...extra})}));
  const body=response.headers.get('content-type')==='application/pdf'?null:await response.json();
  return {status:response.status,body,result:body?.results?.[0],paths,writes,searches,labels};
}

test('agenda usa cache encerrado, exceto com force booleano, e retorna shipmentId',async()=>{
  for(const force of [undefined,false,'true',1,true]){
    const {result,paths}=await invoke('agenda',{force,local:{agenda:cached},shipment:{status:'delivered'}});
    strictEqual(result.shipmentId,'55');
    deepStrictEqual(paths,force===true?['/orders/11','/shipments/55']:[]);
  }
});

test('cancelamento com dados incompletos busca envio e SLA e mantém os campos nas duas agendas',async()=>{
  for(const source of ['order','snapshot']){
    const {result,paths,writes}=await invoke('agenda',{force:true,local:{source,agenda:cached,snapshot_kind:'fiscal_order'},
      remote:{status:'cancelled',shipping:null},shipment:{status:'cancelled'},sla:new Response(null,{status:404})});
    deepStrictEqual(paths,['/orders/11','/shipments/55','/shipments/55/sla']);
    deepStrictEqual(result,{orders:['11'],shipmentId:'55',dispatchAt:cached.dispatch_at,labelAt:cached.label_available_at,
      shipmentStatus:'cancelled',shipmentSubstatus:'picked_up',logisticType:'drop_off',orderStatus:'cancelled'});
    strictEqual(writes.length,1);
    strictEqual(writes[0].query.includes(source==='order'?'fiscal_agenda':'fiscal_snapshot_agenda'),true);
    if(source==='snapshot')strictEqual(writes[0].params.includes('fiscal_order'),true);
    for(const value of ['55',cached.dispatch_at,cached.label_available_at,'cancelled','picked_up','drop_off'])
      strictEqual(writes[0].params.includes(value),true);
  }
});

test('cancelamento local ou no snapshot prevalece sobre paid e consulta SLA mesmo para Full',async()=>{
  for(const local of [{status:'cancelled'},{snapshot_status:'cancelled'},{source:'snapshot',status:'cancelled'}]){
    const {result,paths}=await invoke('agenda',{local:{...local,snapshot_shipment_id:'55'},remote:{shipping:null},
      shipment:{status:'delivered',logistic_type:'fulfillment'},sla:{expected_date:cached.dispatch_at}});
    deepStrictEqual(paths,['/orders/11','/shipments/55','/shipments/55/sla']);
    strictEqual(result.orderStatus,'cancelled');
    strictEqual(result.dispatchAt,cached.dispatch_at);
    strictEqual(result.shipmentId,'55');
  }
});

test('envio cancelado também consulta SLA e preserva prazo quando inválido',async()=>{
  const {paths,result}=await invoke('agenda',{force:true,local:{agenda:cached},shipment:{status:'cancelled'},sla:{expected_date:'invalid'}});
  deepStrictEqual(paths,['/orders/11','/shipments/55','/shipments/55/sla']);
  strictEqual(result.dispatchAt,cached.dispatch_at);
});

test('emit e label bloqueiam cancelamento na API mesmo com force',async()=>{
  for(const action of ['emit','label']){
    for(const input of [{local:{status:'cancelled'}},{local:{snapshot_status:'cancelled'}},
      {local:{agenda:{remote_order_status:'cancelled'}}},{local:{agenda:{shipment_status:'cancelled'}}},
      {remote:{status:'cancelled'}},{shipment:{status:'cancelled'}}]){
      const {status,paths,body}=await invoke(action,{...input,force:true});
      strictEqual(status===409||!!body?.results?.[0]?.error,true);
      strictEqual(paths.includes('/shipment_labels')||paths.includes('/users/12/invoices/orders'),false);
    }
  }
});

test('rejeita ação mascarada como array e carrinho divergente',async()=>{
  const invalid=await invoke(['emit']);
  strictEqual(invalid.status,400);
  deepStrictEqual(invalid.paths,[]);
  const {paths,status,body}=await invoke('emit',{remote:{pack_id:42},shipment:{status:'ready_to_ship'},pack:{id:43,orders:[{id:11}]}});
  strictEqual(status,409);
  strictEqual(body.error,'pack_mismatch');
  strictEqual(paths.includes('/users/12/invoices/orders'),false);
});

test('pedido pago e envio ativo permitem emissão e etiqueta',async()=>{
  const shipment={status:'ready_to_ship'};
  const emitted=await invoke('emit',{shipment});
  strictEqual(emitted.result.source,'created');
  const label=await invoke('label',{shipment});
  strictEqual(label.paths.at(-1),'/shipment_labels');
  strictEqual(label.status,200);
});

test('agenda reconsulta ao detectar cancelamento local mesmo com cache encerrado e conserva envio ausente',async()=>{
  const {result,paths,writes}=await invoke('agenda',{local:{snapshot_status:'cancelled',agenda:cached},
    remote:{shipping:null},shipment:new Response(null,{status:404}),sla:new Response(null,{status:404})});
  deepStrictEqual(paths,['/orders/11','/shipments/55','/shipments/55/sla']);
  strictEqual(result.orderStatus,'cancelled');
  strictEqual(result.shipmentStatus,cached.shipment_status);
  strictEqual(result.dispatchAt,cached.dispatch_at);
  strictEqual(result.logisticType,cached.logistic_type);
  strictEqual(writes.length,1);
});

test('agenda não consulta SLA de outro vendedor nem altera o cache quando a validação falha',async()=>{
  const {result,paths,writes}=await invoke('agenda',{local:{agenda:cached},force:true,
    remote:{status:'cancelled'},shipment:{sender_id:99}});
  deepStrictEqual(paths,['/orders/11','/shipments/55']);
  strictEqual(result.shipmentId,'55');
  strictEqual(result.dispatchAt,cached.dispatch_at);
  strictEqual(!!result.error,true);
  deepStrictEqual(writes,[]);
});

test('agenda recupera SLA de cancelado mesmo sem cache anterior',async()=>{
  const {result,paths}=await invoke('agenda',{remote:{status:'cancelled'},shipment:{status:'cancelled',logistic_type:'drop_off'},
    sla:{expected_date:'2026-12-22T18:00:00-03:00'}});
  deepStrictEqual(paths,['/orders/11','/shipments/55','/shipments/55/sla']);
  strictEqual(result.orderStatus,'cancelled');
  strictEqual(result.shipmentId,'55');
  strictEqual(result.dispatchAt,cached.dispatch_at);
});

test('pedido com carrinho no snapshot não vira emissão avulsa se ML omitir o carrinho',async()=>{
  const {status,paths}=await invoke('emit',{local:{snapshot_pack:'42'},shipment:{status:'ready_to_ship'}});
  strictEqual(status,409);
  strictEqual(paths.includes('/users/12/invoices/orders'),false);
});

test('troca de envio com cancelamento incompleto não mistura envios nem apaga o histórico',async()=>{
  const {result,writes,paths}=await invoke('agenda',{force:true,local:{agenda:{...cached,shipment_id:'44'}},
    remote:{status:'cancelled'},shipment:{status:'cancelled'}});
  deepStrictEqual(paths,['/orders/11','/shipments/55','/shipments/55/sla']);
  strictEqual(result.orderStatus,'cancelled');
  strictEqual(result.shipmentId,'44');
  strictEqual(result.dispatchAt,cached.dispatch_at);
  strictEqual(!!result.error,true);
  deepStrictEqual(writes,[]);
});

test('descoberta usa uma janela por conta até through e persiste cancelamento sem baixa de estoque',async t=>{
  let now=Date.parse('2026-01-01T02:59:59.999Z');
  t.mock.method(Date,'now',()=>now);
  const accounts=await invoke('accounts');
  now+=1;
  deepStrictEqual(accounts.body.accountIds,[id]);
  const extra={through:accounts.body.through,part:0,account:id,orderIds:undefined};
  const {status,body,paths,writes,searches}=await invoke('discover',{extra});
  strictEqual(status,200);
  strictEqual(body.count,1);
  deepStrictEqual(paths,['/orders/search']);
  deepStrictEqual(searches,[{seller:'12',sort:'date_desc',limit:'50',offset:'0',
    'order.date_created.from':'2025-12-30T03:00:00.000Z','order.date_created.to':'2026-01-01T02:59:59.999Z'}]);
  strictEqual(writes.length,1);
  strictEqual(writes[0].query.includes("'fiscal_order'"),true);
  strictEqual(JSON.parse(writes[0].params.at(-1))[0].status,'cancelled');
});

test('partes antigas não consultam histórico nem gravam vendas e exigem permissão',async()=>{
  for(const part of [0,1,29]){
    const extra={through:Date.now(),part,account:id};
    strictEqual((await invoke('discover',{extra,allowed:false})).status,403);
    if(part===0)continue;
    const {status,body,paths,writes}=await invoke('discover',{extra});
    strictEqual(status,200);
    deepStrictEqual(body,{count:0});
    deepStrictEqual(paths,[]);
    deepStrictEqual(writes,[]);
  }
});

test('valida conta, parte e validade de through inclusive para clientes antigos',async t=>{
  const now=Date.now();
  t.mock.method(Date,'now',()=>now);
  const extra={through:now,part:0,account:id};
  strictEqual((await invoke('discover',{extra:{...extra,through:now-3600000}})).status,200);
  for(const invalid of [{part:-1},{part:0.5},{part:30},{part:'1'},{account:'inválida'},{through:now+1},
    {through:now-3600001},{part:1,through:now+1},{part:29,account:null}]){
    const {status,body,paths}=await invoke('discover',{extra:{...extra,...invalid}});
    strictEqual(status,400);
    strictEqual(body.error,'invalid_window');
    deepStrictEqual(paths,[]);
  }
});

test('cancelamento sem SLA usa limite de preparo informado pelo envio, sem inventar data',async()=>{
  const {result}=await invoke('agenda',{remote:{status:'cancelled'},
    shipment:{status:'cancelled',lead_time:{estimated_handling_limit:{date:'2026-12-28T15:00:00-03:00'}}},
    sla:new Response(null,{status:404})});
  strictEqual(result.dispatchAt,'2026-12-28T18:00:00.000Z');
});

test('impressão confere envio, conta e estado antes de obter o PDF oficial uma única vez',async()=>{
  const shipment={status:'ready_to_ship',substatus:'printed'};
  const extra={kind:'label',shipments:['55']};
  const {status,body,paths}=await invoke('dispatch',{extra,shipment});
  strictEqual(status,200);
  strictEqual(atob(body.results[0].pdf),'%PDF-1.4');
  deepStrictEqual(paths,['/orders/11','/shipments/55','/shipment_labels']);
  for(const overrides of [{allowed:false},{local:{status:'cancelled'}},{shipment:{...shipment,status:'shipped'}},
    {shipment:{...shipment,logistic_type:'fulfillment'}},{extra:{...extra,shipments:['88']}},
    {remote:{pack_id:42},pack:{id:42,orders:[{id:11},{id:13}]}},{remote:{status:'cancelled'}}]){
    const result=await invoke('dispatch',{extra,shipment,...overrides});
    strictEqual(result.status>=400,true);
    strictEqual(result.paths.includes('/shipment_labels'),false);
  }
});

const ready={status:'ready_to_ship',substatus:'ready_to_print'};
const thermal={kind:'label',format:'zpl2',shipments:['55']};
const zpl=Buffer.from('^XA^FDabc^FS^XZ');
const label=format=>new Response(format==='zpl2'?zpl:'%PDF-1.4');

test('lote ZPL2 recebe uma etiqueta oficial por envio sem baixar PDFs',async()=>{
  for(const preview of [undefined,false]){
    const extra={...thermal,preview,orderIds:[id,secondId],shipments:['55','56']};
    const {status,labels,body}=await invoke('dispatch',{extra,shipment:ready,secondShipment:56,label});
    strictEqual(status,200);
    deepStrictEqual(labels,['55','56'].map(shipment_ids=>({method:'GET',shipment_ids,response_type:'zpl2'})));
    deepStrictEqual(body.results,[
      {shipment:'55',orders:[{id:'11',pack:null}],zpl2:zpl.toString('base64')},
      {shipment:'56',orders:[{id:'13',pack:null}],zpl2:zpl.toString('base64')},
    ]);
  }
});

test('prévia de dois pedidos do mesmo envio inclui um único PDF oficial',async()=>{
  const extra={...thermal,preview:true,orderIds:[id,secondId],shipments:['55','55']};
  const {labels,body}=await invoke('dispatch',{extra,shipment:ready,secondShipment:55,label});
  deepStrictEqual(labels,['zpl2','pdf'].map(response_type=>({method:'GET',shipment_ids:'55',response_type})));
  deepStrictEqual(body.results,[{shipment:'55',orders:[{id:'11',pack:null},{id:'13',pack:null}],
    zpl2:zpl.toString('base64'),pdf:btoa('%PDF-1.4')}]);
});

test('opções inválidas e prévia de vários envios falham antes de baixar etiquetas',async()=>{
  for(const options of [{kind:'sheet'},{format:'png'},{format:null},{preview:'true'},{preview:1},
    {format:undefined,preview:true},{preview:true,orderIds:[id,secondId],shipments:['55','56']}]){
    const {status,paths,body}=await invoke('dispatch',{extra:{...thermal,...options},shipment:ready,
      secondShipment:options.orderIds?56:undefined,label});
    strictEqual(status,400);
    deepStrictEqual(body,{error:'invalid_request'});
    deepStrictEqual(paths,[]);
  }
});

test('falha no ZPL2 ou PDF da prévia não expõe dados do provedor nem retorna etiqueta parcial',async()=>{
  for(const failed of ['zpl2','pdf']){
    const {status,body,labels}=await invoke('dispatch',{extra:{...thermal,preview:true},shipment:ready,
      label:format=>format===failed?new Response('Nome e endereço',{status:failed==='pdf'?403:200}):label(format)});
    strictEqual(status,503);
    deepStrictEqual(body,{error:'invoice_service_unavailable'});
    strictEqual(labels.length,failed==='pdf'?2:1);
  }
});

test('folha usa os itens originais sem baixar etiquetas nem emitir nota',async()=>{
  const remote={buyer:{first_name:'João',last_name:'da Silva'},order_items:[
    {item:{id:'MLB1',title:'Manta King',seller_sku:'ABC',variation_attributes:[{name:'Cor',value_name:'Areia'}]},quantity:3}]};
  const result=await invoke('dispatch',{remote,extra:{kind:'sheet',shipments:['55']},
    shipment:{status:'ready_to_ship',substatus:'ready_to_print'}});
  deepStrictEqual(result.body.results,[{shipment:'55',orders:[{id:'11',pack:null,buyer:'João da Silva',
    items:[{title:'Manta King',sku:'ABC',variation:['Cor: Areia'],quantity:3}]}]}]);
  deepStrictEqual(result.paths,['/orders/11','/shipments/55']);
});

test('recupera apenas os itens da venda sem catálogo e confere o envio antes do vínculo',async()=>{
  const remote={order_items:[{item:{id:'MLB1',title:'Manta',variation_id:123,seller_sku:'ABC'},quantity:2}]};
  const {body,paths}=await invoke('dispatch_items',{remote,local:{snapshot_shipment_id:'55'}});
  deepStrictEqual(paths,['/orders/11']);
  deepStrictEqual(body.results,[{listingId:'MLB1',variationId:'123',title:'Manta',quantity:2,sku:'ABC',id}]);
  const changed=await invoke('dispatch_items',{remote,local:{snapshot_shipment_id:'66'}});
  deepStrictEqual(changed.body.results,[]);
});

test('a ausência temporária do SLA não apaga o prazo de um envio pendente já conferido',async()=>{
  for(const source of ['order','snapshot']){
    const agenda={...cached,checked_at:'2026-12-28T13:27:00.123456+00:00',shipment_status:'ready_to_ship',shipment_substatus:'printed'};
    const {result,writes}=await invoke('agenda',{force:true,local:{agenda,source},shipment:{status:'ready_to_ship',substatus:'printed'},
      sla:source==='order'?new Response(null,{status:404}):{expected_date:null}});
    strictEqual(result.dispatchAt,agenda.dispatch_at);
    strictEqual(result.shipmentStatus,'ready_to_ship');
    strictEqual(writes[0].params.includes(agenda.dispatch_at),true);
    strictEqual(writes[0].query.includes('::text::timestamptz'),true);
    strictEqual(writes[0].params.includes(agenda.checked_at),true);
  }
});

test('usa novo SLA válido e nunca herda o prazo de outro envio',async()=>{
  const shipment={status:'ready_to_ship',substatus:'printed',logistic_type:'drop_off'};
  const next='2026-12-29T18:00:00.000Z';
  const updated=await invoke('agenda',{force:true,local:{agenda:cached},shipment,sla:{expected_date:next}});
  strictEqual(updated.result.dispatchAt,next);
  const local={agenda:{...cached,shipment_id:'44'}};
  const changed=await invoke('agenda',{force:true,local,shipment});
  strictEqual(changed.result.dispatchAt,null);
  const fallback=await invoke('agenda',{force:true,local,shipment:{...shipment,lead_time:{estimated_handling_limit:{date:next}}}});
  strictEqual(fallback.result.dispatchAt,next);
});

test('envio já postado é encerrado mesmo se o prazo em cache for de hoje',async()=>{
  const {result,paths}=await invoke('agenda',{force:true,local:{agenda:cached},shipment:{status:'shipped',substatus:'in_hub'}});
  strictEqual(result.shipmentStatus,'shipped');
  strictEqual(result.shipmentSubstatus,'in_hub');
  strictEqual(paths.includes('/shipments/55/sla'),false);
});

test('nenhum usuário pode forçar um ciclo automático informando pedidos ou organização',async()=>{
  const {status,paths}=await invoke('automatic',{extra:{cycle:id}});
  strictEqual(status,403);
  deepStrictEqual(paths,[]);
  globalThis.fakeDatabase=Object.assign(async()=>[],{end:async()=>{}});
  const denied=await handler(new Request('https://local.invalid',{method:'POST',body:JSON.stringify({action:'automatic',cycle:id})}));
  strictEqual(denied.status,403);
  deepStrictEqual(paths,[]);
});

test('o manifesto pareado usa a mesma venda para a variação, a folha e o ZPL',async()=>{
  const remote={order_items:[{item:{id:'MLB1',variation_id:123,title:'Manta',seller_sku:'ABC'},quantity:2}]};
  const {result,labels}=await invoke('dispatch',{remote,label,shipment:ready,extra:{...thermal,preview:true,paired:true}});
  deepStrictEqual(result.orders[0].products,[{order_id:id,product_key:'sku:ABC:variant',quantity:2}]);
  strictEqual(result.orders[0].items[0].quantity,2);
  strictEqual(result.zpl2,zpl.toString('base64'));
  deepStrictEqual(labels.map(l=>l.shipment_ids),['55','55']);
});

test('falha na conferência pareada só expõe o identificador solicitado',async()=>{
  const {body,status}=await invoke('dispatch',{extra:{...thermal,paired:true},shipment:ready,remote:{shipping:{id:66}}});
  strictEqual(status,503);
  deepStrictEqual(body,{error:'dispatch_check',shipment:'55'});
});

test('Brother confere envio e SKU sem acessar etiquetas ou marcar impressão',async()=>{
  const remote={order_items:[{item:{id:'MLB1',variation_id:123,title:'Manta',seller_sku:'ABC'},quantity:2}]};
  const {result,paths,labels}=await invoke('dispatch',{remote,shipment:ready,extra:{kind:'sheet',shipments:['55'],paired:true}});
  deepStrictEqual(paths,['/orders/11','/shipments/55']);
  deepStrictEqual(labels,[]);
  deepStrictEqual(result.orders[0].products,[{order_id:id,product_key:'sku:ABC:variant',quantity:2}]);
  strictEqual(result.orders[0].items[0].quantity,2);
  strictEqual(result.zpl2,undefined);
});
