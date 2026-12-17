import { strToU8,Zip,ZipDeflate } from 'fflate';
import { buildManagerialOrdersXml,type ManagerialOrder,type ManagerialXmlPeriod } from './managerialXml';

export function buildManagerialOrdersZipArchive(orders:ManagerialOrder[],period:ManagerialXmlPeriod){
  const chunks:Uint8Array[]=[];let size=0;let failure:Error|null=null;
  const archive=new Zip((error,chunk)=>{if(error){failure=error;return}chunks.push(chunk);size+=chunk.length});
  const width=Math.max(6,String(orders.length).length);
  for(const [index,order] of orders.entries()){
    const safeId=order.external_order_id.replace(/[^a-zA-Z0-9._-]+/g,'-').replace(/^-+|-+$/g,'').slice(0,80)||'sem-id';
    const file=new ZipDeflate(`XML/pedido-${String(index+1).padStart(width,'0')}-${safeId}.xml`,{level:1});
    archive.add(file);file.push(strToU8(buildManagerialOrdersXml([order],period)),true);
  }
  archive.end();
  if(failure)throw failure;
  const result=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){result.set(chunk,offset);offset+=chunk.length}
  return result;
}
