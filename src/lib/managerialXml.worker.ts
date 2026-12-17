import { buildManagerialOrdersZipArchive } from './managerialXmlArchive';
import type { ManagerialOrder,ManagerialXmlPeriod } from './managerialXml';

type Request={orders:ManagerialOrder[];period:ManagerialXmlPeriod};
type Response={archive?:ArrayBuffer;error?:string};
type WorkerScope={onmessage:((event:MessageEvent<Request>)=>void)|null;postMessage:(message:Response,transfer?:Transferable[])=>void};
const scope=self as unknown as WorkerScope;

scope.onmessage=event=>{
  try{const archive=buildManagerialOrdersZipArchive(event.data.orders,event.data.period);
    const buffer=archive.buffer as ArrayBuffer;scope.postMessage({archive:buffer},[buffer]);
  }catch{scope.postMessage({error:'Não foi possível compactar os pedidos.'})}
};
