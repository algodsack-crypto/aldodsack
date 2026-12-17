import { invoke,isTauri } from '@tauri-apps/api/core';
import { buildManagerialOrdersZipArchive } from './managerialXmlArchive';

export type ManagerialOrderItem={sku:string;title:string;quantity:number;unit_price_minor:number;discount_minor:number;
  fee_minor:number;freight_minor:number;tax_minor:number;total_minor:number;currency:string};
export type ManagerialPayment={provider:string;external_payment_id:string;status:string;amount_minor:number;
  refunded_minor:number;currency:string;occurred_at:string};
export type ManagerialRefund={external_refund_id:string;amount_minor:number;currency:string;occurred_at:string};
export type ManagerialOrder={external_order_id:string;channel:string;status:string;currency:string;created_at:string;
  sales_recognized_at:string;subtotal_minor:number;discount_minor:number;fee_minor:number;freight_minor:number;
  tax_minor:number;total_minor:number;refunded_minor:number;customer:{name:string|null;email:string|null;phone:string|null};
  items:ManagerialOrderItem[];payments:ManagerialPayment[];refunds:ManagerialRefund[]};
export type ManagerialXmlPeriod={start:string;endExclusive:string;channel:string|null;generatedAt:string};
export class ManagerialExportError extends Error {}

const xmlText=(value:unknown)=>Array.from(String(value??'')).filter(char=>{const code=char.codePointAt(0)??0;
  return code===9||code===10||code===13||(code>=32&&code<=0xD7FF)||(code>=0xE000&&code<=0xFFFD)||code>=0x10000;
}).join('');
const xmlEscape=(value:unknown)=>xmlText(value).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
  .replaceAll('"','&quot;').replaceAll("'",'&apos;');
const attributes=(values:Record<string,unknown>)=>Object.entries(values).map(([key,value])=>` ${key}="${xmlEscape(value)}"`).join('');

export function buildManagerialOrdersXml(orders:ManagerialOrder[],period:ManagerialXmlPeriod){
  const body=orders.map(order=>`    <pedido${attributes({'id-externo':order.external_order_id,canal:order.channel,
    situacao:order.status,moeda:order.currency,'criado-em':order.created_at,'venda-reconhecida-em':order.sales_recognized_at})}>
      <cliente${attributes({nome:order.customer?.name,email:order.customer?.email,telefone:order.customer?.phone})}/>
      <valores${attributes({'subtotal-centavos':order.subtotal_minor,'desconto-centavos':order.discount_minor,
        'taxas-centavos':order.fee_minor,'frete-centavos':order.freight_minor,'impostos-centavos':order.tax_minor,
        'total-centavos':order.total_minor,'reembolsado-centavos':order.refunded_minor})}/>
      <itens>
${order.items.map(item=>`        <item${attributes({sku:item.sku,titulo:item.title,quantidade:item.quantity,moeda:item.currency,
          'preco-unitario-centavos':item.unit_price_minor,'desconto-centavos':item.discount_minor,'taxas-centavos':item.fee_minor,
          'frete-centavos':item.freight_minor,'impostos-centavos':item.tax_minor,'total-centavos':item.total_minor})}/>`).join('\n')}
      </itens>
      <pagamentos>
${order.payments.map(payment=>`        <pagamento${attributes({provedor:payment.provider,'id-externo':payment.external_payment_id,
          situacao:payment.status,moeda:payment.currency,'valor-centavos':payment.amount_minor,
          'reembolsado-centavos':payment.refunded_minor,'ocorrido-em':payment.occurred_at})}/>`).join('\n')}
      </pagamentos>
      <reembolsos>
${order.refunds.map(refund=>`        <reembolso${attributes({'id-externo':refund.external_refund_id,moeda:refund.currency,
          'valor-centavos':refund.amount_minor,'ocorrido-em':refund.occurred_at})}/>`).join('\n')}
      </reembolsos>
    </pedido>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<relatorio-pedidos tipo="gerencial-nao-fiscal" gerado-em="${xmlEscape(period.generatedAt)}">
  <aviso>Documento gerencial para apoio contábil; não substitui XML fiscal de NF-e ou NFC-e.</aviso>
  <periodo${attributes({'data-inicial':period.start,'data-final-exclusiva':period.endExclusive,
    canal:period.channel||'todos'})}/>
  <resumo total-pedidos="${orders.length}"/>
  <pedidos>
${body}
  </pedidos>
</relatorio-pedidos>\n`;
}

export function buildManagerialOrdersZip(orders:ManagerialOrder[],period:ManagerialXmlPeriod){
  return Promise.resolve(buildManagerialOrdersZipArchive(orders,period));
}

function archiveToBase64(archive:Uint8Array){let binary='';const chunkSize=32_768;
  for(let offset=0;offset<archive.length;offset+=chunkSize)
    binary+=String.fromCharCode(...archive.subarray(offset,offset+chunkSize));
  return btoa(binary);
}

export async function collectManagerialOrderPages(fetchPage:(offset:number,limit:number)=>Promise<{
  rows:ManagerialOrder[];total:number}>) {
  const result:ManagerialOrder[]=[];const pageSize=500;
  for(;;){const page=await fetchPage(result.length,pageSize);result.push(...page.rows);
    if(result.length>=page.total)return result;
    if(!page.rows.length)throw new Error('A exportação retornou menos pedidos que o total informado.');
  }
}

export async function downloadManagerialOrdersXml(orders:ManagerialOrder[],period:Omit<ManagerialXmlPeriod,'generatedAt'>){
  const generatedAt=new Date();let archive:Uint8Array;
  try{archive=await buildManagerialOrdersZip(orders,{...period,generatedAt:generatedAt.toISOString()})}
  catch{throw new ManagerialExportError('Não foi possível gerar os arquivos XML do ZIP.')}
  const channel=(period.channel??'todos').replace(/[^a-zA-Z0-9_-]+/g,'-');
  const filename=`pedidos-gerenciais-${period.start}-a-${period.endExclusive}-${channel}-${generatedAt.getTime()}.zip`;
  if(isTauri()){try{const path=await invoke<string>('save_managerial_export',{filename,archiveBase64:archiveToBase64(archive)});
    return {filename,path}}catch{throw new ManagerialExportError('Não foi possível salvar o ZIP na pasta Downloads.')}}
  const url=URL.createObjectURL(new Blob([archive.buffer as ArrayBuffer],{type:'application/zip'}));
  const link=document.createElement('a');link.href=url;
  link.download=filename;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),0);
  return {filename,path:null};
}
import { revealItemInDir } from '@tauri-apps/plugin-opener';


export async function revealManagerialOrdersXml(path:string){
  await revealItemInDir(path);
}
