import type { Box, Item, Line, Shipment } from './types';

export const statusNames: Record<string,string> = {
  draft:'Rascunho', preparing:'Em preparação', awaiting:'Aguardando agendamento', scheduled:'Agendada',
  ready:'Pronta para envio', transit:'Em trânsito', received:'Recebida', checking:'Em conferência no Full',
  finished:'Finalizada', discrepancy:'Com divergência', cancelled:'Cancelada',
};
export const transitions: Record<string,string[]> = {
  draft:['preparing'], preparing:['awaiting'], awaiting:['scheduled'], scheduled:['ready'],
  ready:['transit'], transit:['received'], received:['checking'],
  checking:['finished','discrepancy'], discrepancy:['checking','finished'],
};
export const canScan = (status:string) => ['preparing','awaiting','scheduled'].includes(status);
export const beforeDispatch = (status:string) => status==='draft'||canScan(status)||status==='ready';
export const fiscal = (item:Item) => Boolean(item.details.noFiscalCoverage||item.details.no_fiscal_coverage);
export const itemName = (item:Item) => [item.sku||item.mlb,item.title,item.variation].filter(Boolean).join(' · ');
export type Packing = { box:Box; quantities:Record<string,number> };
export type Schedule = Pick<Shipment,'reference'|'center'|'appointment'>;

export function newBox(index:number):Packing {
  return {box:{code:'CX-'+String(index).padStart(2,'0'),weight:0,length:0,width:0,height:0},quantities:{}};
}

export function blocked(item:Item){
  if(fiscal(item))return 'Pendência fiscal';
  if(item.restricted)return 'Produto restrito';
  if(!item.inventory?.trim())return 'Sem inventário Full';
  if(item.local==null||!Number.isSafeInteger(item.local))return 'Sem vínculo local';
  if(item.local<=0)return 'Sem saldo local';
  return '';
}

export function suggested(items:Item[],packs:Packing[],active:number){
  const quantities={...packs[active].quantities};
  const assigned=new Map<string,number>(), used=new Map<string,number>();
  for(const item of items){
    const key=item.mapped||item.id;
    const qty=packs.reduce((n,p)=>n+(p.quantities[item.id]??0),0);
    assigned.set(item.id,qty);
    used.set(key,(used.get(key)??0)+qty);
  }
  for(const item of items){
    if(blocked(item)||!item.send||!Number.isSafeInteger(item.send)||item.send<1)continue;
    const key=item.mapped||item.id, allocated=used.get(key)??0;
    const remaining=Math.min(item.local!-allocated,item.send-(assigned.get(item.id)??0));
    if(remaining>0){
      quantities[item.id]=(quantities[item.id]??0)+remaining;
      used.set(key,allocated+remaining);
    }
  }
  return quantities;
}

export function pack(packs:Packing[],items:Item[]){
  const catalog=new Map(items.map(i=>[i.id,i]));
  const boxes:Box[]=[],lines:Line[]=[];
  const totals=new Map<string,number>();
  for(const {box,quantities} of packs){
    const code=box.code.trim();
    if(!code||boxes.some(b=>b.code===code))throw Error('Use um código exclusivo para cada caixa.');
    if([box.weight,box.length,box.width,box.height].some(n=>!Number.isFinite(n)||n<=0))
      throw Error('Informe peso e medidas positivos para '+code+'.');
    const entries=Object.entries(quantities);
    if(!entries.length)throw Error('Inclua ao menos um produto na caixa '+code+'.');
    boxes.push({...box,code});
    for(const [id,qty] of entries){
      const item=catalog.get(id);
      if(!item||id!==item.mlb+':'+item.variant)throw Error('Revise o cadastro do produto '+id+'.');
      const reason=blocked(item);
      if(reason)throw Error(itemName(item)+' — '+reason+'.');
      const key=item.mapped||id, total=(totals.get(key)??0)+qty;
      if(!Number.isSafeInteger(qty)||qty<=0||total>2147483647)throw Error('Quantidade inválida em '+code+'.');
      if(total>item.local!)throw Error('Quantidade acima do saldo local de '+itemName(item)+'.');
      totals.set(key,total);
      lines.push({id,box:code,qty,checked:0,received:0});
    }
  }
  if(!boxes.length)throw Error('Inclua uma caixa.');
  return {boxes,lines};
}

export function scanItem(raw:string,box:string,shipment:Shipment,items:Item[]){
  if(!canScan(shipment.status))throw Error('Esta remessa não está em separação.');
  const code=raw.trim().toUpperCase();
  const matches=items.filter(item=>code && [item.sku,item.barcode,item.inventory]
    .some(value=>value?.trim().toUpperCase()===code));
  if(!matches.length)throw Error('Código não encontrado. Confira o produto.');
  if(matches.length!==1)throw Error('Código ambíguo. Leia outro identificador.');
  const item=matches[0];
  const line=shipment.lines.find(l=>l.id===item.id&&l.box===box);
  if(!line)throw Error('Produto fora da caixa selecionada.');
  if(line.checked>=line.qty)throw Error('Quantidade já conferida nesta caixa.');
  return item;
}

export function receipt(lines:Line[],edits:Record<number,string>){
  const changes:Line[]=[];
  let pending=0;
  lines.forEach((line,i)=>{
    const raw=edits[i];
    const value=raw===undefined?line.received:Number(raw);
    if(raw?.trim()===''||!Number.isSafeInteger(value)||value<line.received||value>line.qty)
      throw Error('Informe o acumulado entre '+line.received+' e '+line.qty+' em '+line.box+'.');
    if(value!==line.received)changes.push({...line,received:value});
    pending+=line.qty-value;
  });
  return {changes,pending};
}
