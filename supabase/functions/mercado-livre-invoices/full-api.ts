type Input = {
  seller:string; get:(path:string)=>Promise<Response>; listings:string[]; inventories:string[]; discover?:boolean; operationCount?:number;
  offset:number; since:string; today:string; scroll:string|null;
};
type Full = {
  items:{mlb:string;variant:string;inventory:string|null;photo:string|null;product:string|null;title:string;sku:string;variation:string}[];
  stocks:{inventory:string;total:number;available:number;unavailable:number;details:Record<string,number>}[];
  plans:{inventory:string;suggested:number|null;restricted:boolean;history:{start:string;end:string;sold:number;out:number}[];urgency:string|null}[];
  operations:{id:string;inventory:string;at:string;type:string;delta:number;available:number|null;reference:string|null}[];
  offset:number;scroll:string|null;errors:string[];
};

function check(valid:unknown):asserts valid {
  if(!valid)throw Error('invalid');
}
function object(value:unknown){
  check(value && typeof value==='object' && !Array.isArray(value));
  return value as Record<string,unknown>;
}
function list(value:unknown):unknown[]{
  check(Array.isArray(value));
  return value;
}
function text(value:unknown){
  return typeof value==='string'?value.trim():'';
}
function id(value:unknown){
  check((typeof value==='string'||Number.isSafeInteger(value)) && /^[1-9]\d*$/.test(String(value)));
  return String(value);
}
function inventoryId(value:unknown){
  check(typeof value==='string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value));
  return value;
}
function count(value:unknown){
  check(typeof value==='number' && Number.isSafeInteger(value) && value>=0);
  return value;
}
function date(value:unknown){
  check(typeof value==='string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
    new Date(value).toISOString().slice(0,10)===value);
  return value;
}

function sku(item:Record<string,unknown>){
  const attr=list(item.attributes??[]).map(object).find(a=>a.id==='SELLER_SKU');
  return text(attr?.value_name)||text(item.seller_sku)||text(item.seller_custom_field);
}
function photo(item:Record<string,unknown>,pictureId:unknown){
  const pictures=list(item.pictures??[]).map(object);
  const picture=pictures.find(p=>p.id===pictureId)??pictures[0];
  for(const src of [picture?.secure_url,picture?.url,item.secure_thumbnail,item.thumbnail]){
    if(typeof src==='string' && /^https?:\/\/(?:[a-z0-9-]+\.)*mlstatic\.com\/[^\s?#\\]+$/i.test(src))
      return src.replace(/^http:/i,'https:');
  }
  return null;
}

function listing(body:unknown,mlb:string,seller:string):Full['items']{
  const item=object(body), title=text(item.title);
  check(item.id===mlb && id(item.seller_id)===seller && (item.site_id===undefined||item.site_id==='MLB') && title);
  const variants=list(item.variations??[]).map(object);
  const seen=new Set<string>();
  return (variants.length?variants:[item]).map(v=>{
    const variant=variants.length?id(v.id):'';
    check(!seen.has(variant));
    seen.add(variant);
    const product=v.user_product_id??item.user_product_id??null;
    check(product===null||typeof product==='string' && /^(MLBU|U)\d+$/.test(product));
    const variation=list(v.attribute_combinations??[]).map(object).map(a=>
      [text(a.name),text(a.value_name)].filter(Boolean).join(': ')).filter(Boolean).join(', ');
    return {mlb,variant,inventory:v.inventory_id==null?null:inventoryId(v.inventory_id),
      photo:photo(item,list(v.picture_ids??[])[0]),product,title,sku:sku(v)||sku(item),variation};
  });
}

function stock(body:unknown,inventory:string):Full['stocks'][number]{
  const data=object(body), total=count(data.total), available=count(data.available_quantity),
    unavailable=count(data.not_available_quantity);
  check(data.inventory_id===inventory && total===available+unavailable);
  const details:Record<string,number>={};
  for(const entry of list(data.not_available_detail??[])){
    const {status,quantity}=object(entry);
    check(typeof status==='string' && /^[a-z][a-zA-Z_]{0,63}$/.test(status) && !(status in details));
    const key=status==='damage'?'damaged':status;
    check(!(key in details));
    details[key]=count(quantity);
  }
  return {inventory,total,available,unavailable,details};
}

function plan(row:unknown):Full['plans'][number]|null{
  const data=object(row), inventory=object(data.identifiers).inventory_id;
  if(inventory===null)return null;
  check(data.recommendation!==undefined);
  const rec=object(data.recommendation??{}), quantity=rec.suggested_quantity;
  let suggested=null;
  if(quantity!=null){
    const q=object(quantity);
    if(q.type==='exact')suggested=count(q.value);
    else check(q.type==='range' && count(q.min)<=count(q.max));
  }
  const restricted=rec.recommendation_type==='NO_REPLENISHMENT_BY_RESTRICTION' ||
    list(object(data.product??{}).tags??[]).includes('is_restricted');
  const urgency=object(data.stock??{}).shipping_urgency??null;
  check(urgency===null||typeof urgency==='string' && /^[A-Z_]{1,40}$/.test(urgency));
  const history=list(object(data.sales??{}).sales_history??[]).map(value=>{
    const week=object(value), start=date(week.start_date), end=date(week.end_date), out=count(week.days_out_of_stock);
    check(start<=end && out<=7);
    return {start,end,sold:count(week.units_sold),out};
  });
  return {inventory:inventoryId(inventory),suggested,restricted,history,urgency};
}

function operation(row:unknown,seller:string):Full['operations'][number]{
  const data=object(row), at=data.date_created, type=data.type, delta=object(data.detail).available_quantity;
  check(id(data.seller_id)===seller && typeof delta==='number' && Number.isSafeInteger(delta));
  check(typeof at==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(at) &&
    Number.isFinite(Date.parse(at)));
  date(at.slice(0,10));
  check(typeof type==='string' && /^[a-zA-Z_]{1,64}$/.test(type));
  const balance=object(data.result??{}).available_quantity;
  const refs=list(data.external_references??[]).map(object);
  const ref=refs.find(r=>r.type==='inbound_id')??refs.find(r=>r.type==='shipment_id');
  const reference=ref?inventoryId(typeof ref.value==='number'?id(ref.value):ref.value):null;
  return {id:id(data.id),inventory:inventoryId(data.inventory_id),at,type:type.toUpperCase(),delta,
    available:balance==null?null:count(balance),reference};
}

export async function collectFull(input:Input):Promise<Full>{
  const {seller,get,since,today,scroll,offset}=input;
  const output:Full={items:[],stocks:[],plans:[],operations:[],offset,scroll,errors:[]};
  let stopped=false;
  function fail(resource:string,reason:string|number){
    if(reason===429)stopped=true;
    const error=resource+':'+reason;
    if(!output.errors.includes(error))output.errors.push(error);
  }
  function parse(resource:string,read:()=>void){
    try{read();}catch{fail(resource,'invalid');}
  }
  async function request(resource:string,path:string,read:(data:unknown)=>void){
    if(stopped)return;
    let response:Response;
    try{response=await get(path);}catch{return fail(resource,'network');}
    if(!response.ok)return fail(resource,response.status);
    if(response.status===206)fail(resource,206);
    try{read(await response.json());}catch{fail(resource,'invalid');}
  }
  if(!/^[1-9]\d*$/.test(seller)){
    fail('seller','invalid');
    return output;
  }

  const listings=[...new Set(input.listings)].filter(mlb=>{
    if(/^MLB\d+$/.test(mlb))return true;
    fail('items','invalid');
    return false;
  });
  for(let i=0;i<listings.length && !stopped;i+=20){
    const batch=listings.slice(i,i+20);
    await request('items','/items/bulk?ids='+batch.join(','),body=>{
      const pending=new Set(batch);
      for(const entry of list(body))parse('items',()=>{
        const row=object(entry), status=count(row.status_code??row.code);
        check(status>=100 && status<=599);
        if(status!==200)fail('items',status);
        const mlb=row.id??object(row.body).id;
        check(typeof mlb==='string' && pending.delete(mlb));
        if(status===200)output.items.push(...listing(row.body,mlb,seller));
      });
      check(!pending.size);
    });
  }

  const inventories=[...new Set(input.inventories)];
  if(input.discover)for(const {inventory} of output.items){
    if(inventories.length>=16)break;
    if(inventory&&!inventories.includes(inventory))inventories.push(inventory);
  }
  for(let i=0;i<inventories.length && !stopped;i+=4){
    const batch=await Promise.all(inventories.slice(i,i+4).map(async inventory=>{
      let value:Full['stocks'][number]|undefined;
      try{inventoryId(inventory);}catch{return fail('stock','invalid');}
      await request('stock','/inventories/'+inventory+'/stock/fulfillment',body=>{value=stock(body,inventory);});
      return value;
    }));
    for(const value of batch)if(value)output.stocks.push(value);
  }

  if(!Number.isSafeInteger(offset)||offset<0)fail('plans','invalid');
  else await request('plans','/marketplace/fbm/sellers/'+seller+'/user-products/replenishment?country=BR&limit=20&offset='+offset,body=>{
    const page=object(body), paging=object(page.paging), total=count(paging.total), rows=list(page.results);
    const limit=count(paging.limit);
    check(id(page.seller_id)===seller && paging.offset===offset && limit>0 && limit<=20);
    check(rows.length?rows.length<=limit && offset+rows.length<=total:offset>=total);
    if(list(page.warnings??[]).length)fail('plans',206);
    for(const row of rows)parse('plans',()=>{
      const value=plan(row);
      if(value)output.plans.push(value);
    });
    output.offset=offset+rows.length<total?offset+rows.length:0;
  });

  if(stopped)return output;

  try{
    check(date(since)<date(today) && Date.parse(today)-Date.parse(since)<=60*86400000);
  }catch{
    fail('operations','invalid');
    return output;
  }
  // Only request movements of inventory codes confirmed by the seller's stock endpoint.
  // A scroll expires after five minutes, so finish paging in this invocation.
  const codes=output.stocks.slice(0,input.operationCount).map(s=>s.inventory);
  if(input.operationCount===0){fail('operations',429);return output;}
  if(input.discover&&!codes.length)return output;
  for(let n=0;n<6&&!stopped;n++){
    const params=new URLSearchParams({seller_id:seller,date_from:since,date_to:today,limit:'100'});
    if(codes.length)params.set('inventory_id',codes.join(','));
    if(output.scroll)params.set('scroll',output.scroll);
    await request('operations','/stock/fulfillment/operations/search?'+params,body=>{
      const page=object(body), paging=object(page.paging), next=paging.scroll, rows=list(page.results);
      check((next===null||typeof next==='string') && rows.length<=1000);
      if(paging.total!==undefined)check(count(paging.total)>=rows.length);
      for(const row of rows)parse('operations',()=>{
        const movement=operation(row,seller);
        check(!codes.length||codes.includes(movement.inventory));
        output.operations.push(movement);
      });
      output.scroll=next||null;
    });
    if(!output.scroll||output.errors.some(e=>e.startsWith('operations:')))break;
  }
  if(output.scroll&&!output.errors.some(e=>e.startsWith('operations:')))fail('operations','partial');
  return output;
}
