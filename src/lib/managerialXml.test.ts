import { describe,expect,it,vi } from 'vitest';
import { unzipSync,strFromU8 } from 'fflate';
import { buildManagerialOrdersXml,buildManagerialOrdersZip,collectManagerialOrderPages,downloadManagerialOrdersXml,
  type ManagerialOrder } from './managerialXml';
import { buildManagerialOrdersZipArchive } from './managerialXmlArchive';

const {invoke,isTauri}=vi.hoisted(()=>({invoke:vi.fn(),isTauri:vi.fn()}));
vi.mock('@tauri-apps/api/core',()=>({invoke,isTauri}));

function order(index=1):ManagerialOrder {
  return {
    external_order_id:`ML<&\"${index}`,channel:'ML',status:'paid',currency:'BRL',created_at:'2026-12-07T12:00:00Z',
    sales_recognized_at:'2026-12-07T12:05:00Z',subtotal_minor:10990,discount_minor:100,fee_minor:990,
    freight_minor:500,tax_minor:0,total_minor:10390,refunded_minor:1000,
    customer:{name:'Cliente & Cia <teste>',email:'cliente@example.com',phone:'+55 11 99999-9999'},
    items:[{sku:'SKU-1',title:'Manta & Capa',quantity:2,unit_price_minor:5495,discount_minor:100,fee_minor:990,
      freight_minor:500,tax_minor:0,total_minor:10390,currency:'BRL'}],
    payments:[{provider:'Mercado Livre',external_payment_id:'PAY-1',status:'partially_refunded',amount_minor:10390,
      refunded_minor:1000,currency:'BRL',occurred_at:'2026-12-07T12:05:00Z'}],
    refunds:[{external_refund_id:'REF-1',amount_minor:1000,currency:'BRL',occurred_at:'2026-12-08T12:00:00Z'}],
  };
}

describe('XML gerencial de pedidos',()=>{
  it('gera um XML válido, explícito como não fiscal e escapa dados do marketplace',()=>{
    const invalid=order();invalid.customer.name='Cliente\u0001 válido';
    const xml=buildManagerialOrdersXml([invalid],{start:'2026-12-07',endExclusive:'2026-12-14',channel:null,
      generatedAt:'2026-12-14T15:00:00Z'});
    const document=new DOMParser().parseFromString(xml,'application/xml');
    expect(document.querySelector('parsererror')).toBeNull();
    expect(document.documentElement.getAttribute('tipo')).toBe('gerencial-nao-fiscal');
    expect(document.querySelector('periodo')?.getAttribute('data-final-exclusiva')).toBe('2026-12-14');
    expect(document.querySelectorAll('pedido')).toHaveLength(1);
    expect(document.querySelector('pedido')?.getAttribute('id-externo')).toBe('ML<&"1');
    expect(document.querySelector('cliente')?.getAttribute('nome')).toBe('Cliente válido');
    expect(document.querySelector('item')?.getAttribute('titulo')).toBe('Manta & Capa');
    expect(document.querySelector('aviso')?.textContent).toContain('não substitui XML fiscal');
  });

  it('gera por streaming uma pasta XML com um arquivo para cada um dos 10.000 pedidos',()=>{
    const orders=Array.from({length:10_000},(_,index)=>order(index+1));
    orders[1].external_order_id=`ML-${'X'.repeat(500)}`;
    const zip=buildManagerialOrdersZipArchive(orders,{start:'2026-12-07',endExclusive:'2026-12-14',channel:'ML',
      generatedAt:'2026-12-14T15:00:00Z'});
    const files=unzipSync(zip);const names=Object.keys(files);
    expect(names).toHaveLength(10_000);
    expect(names[0]).toBe('XML/pedido-000001-ML-1.xml');
    expect(names[1].length).toBeLessThan(180);
    expect(names.at(-1)).toBe('XML/pedido-010000-ML-10000.xml');
    for(const name of names)expect(strFromU8(files[name]).match(/<pedido /g),name).toHaveLength(1);
    for(const name of [names[0],names.at(-1)!]){
      const document=new DOMParser().parseFromString(strFromU8(files[name]),'application/xml');
      expect(document.querySelector('parsererror'),name).toBeNull();
      expect(document.querySelectorAll('pedido'),name).toHaveLength(1);
      expect(document.querySelector('resumo')?.getAttribute('total-pedidos'),name).toBe('1');
    }
  },15_000);

  it('delega a compactação ao Web Worker e encerra o worker ao concluir',async()=>{
    const archive=buildManagerialOrdersZipArchive([order()],{start:'2026-12-07',endExclusive:'2026-12-14',channel:'ML',
      generatedAt:'2026-12-14T15:00:00Z'});
    const postMessage=vi.fn();const terminate=vi.fn();
    class WorkerStub {
      onmessage:((event:MessageEvent<{archive:ArrayBuffer}>)=>void)|null=null;
      onerror:((event:ErrorEvent)=>void)|null=null;
      postMessage=postMessage.mockImplementation(()=>setTimeout(()=>this.onmessage?.(new MessageEvent('message',{
        data:{archive:archive.buffer as ArrayBuffer},
      })),0));
      terminate=terminate;
    }
    vi.stubGlobal('Worker',WorkerStub);
    const pending=buildManagerialOrdersZip([order()],{start:'2026-12-07',endExclusive:'2026-12-14',channel:'ML',
      generatedAt:'2026-12-14T15:00:00Z'});
    expect(postMessage).toHaveBeenCalledOnce();
    expect(terminate).not.toHaveBeenCalled();
    await expect(pending).resolves.toEqual(archive);
    expect(terminate).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
  });

  it('grava o ZIP no desktop e devolve o caminho real usado para revelação',async()=>{
    const archive=buildManagerialOrdersZipArchive([order()],{start:'2026-12-07',endExclusive:'2026-12-14',channel:'ML',
      generatedAt:'2026-12-14T15:00:00Z'});
    class WorkerStub {
      onmessage:((event:MessageEvent<{archive:ArrayBuffer}>)=>void)|null=null;
      onerror:((event:ErrorEvent)=>void)|null=null;
      postMessage=()=>setTimeout(()=>this.onmessage?.(new MessageEvent('message',{
        data:{archive:archive.buffer as ArrayBuffer},
      })),0);
      terminate=vi.fn();
    }
    vi.stubGlobal('Worker',WorkerStub);
    isTauri.mockReturnValue(true);invoke.mockResolvedValue('C:\\Users\\Loja\\Downloads\\pedidos.zip');
    const result=await downloadManagerialOrdersXml([order()],{start:'2026-12-07',endExclusive:'2026-12-14',channel:'ML'});
    expect(invoke).toHaveBeenCalledWith('save_managerial_export',expect.any(Uint8Array),{
      headers:{'x-file-name':expect.stringMatching(/^pedidos-gerenciais-2026-12-07-a-2026-12-14-ML-\d+\.zip$/)},
    });
    expect(result).toEqual({filename:expect.stringMatching(/^pedidos-gerenciais-2026-12-07-a-2026-12-14-ML-\d+\.zip$/),
      path:'C:\\Users\\Loja\\Downloads\\pedidos.zip'});
    vi.unstubAllGlobals();
  });

  it('busca todas as páginas do RPC, inclusive quando o total é múltiplo de 500',async()=>{
    const fetchPage=vi.fn(async(offset:number,limit:number)=>({
      rows:Array.from({length:Math.min(limit,1000-offset)},(_,index)=>order(offset+index+1)),total:1000,
    }));
    const orders=await collectManagerialOrderPages(fetchPage);
    expect(orders).toHaveLength(1000);
    expect(fetchPage.mock.calls).toEqual([[0,500],[500,500]]);
  });
});
