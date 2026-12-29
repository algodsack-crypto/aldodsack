import {zipSync,strToU8} from 'fflate';
import {expect,it,vi} from 'vitest';
// @ts-ignore jsdom needs Web Crypto from Node. The frontend config omits Node types.
import {webcrypto} from 'node:crypto';
import {checkUniqueLabels,checkZplShipment,unpackZpl,zplBytes,shippingZpl} from './zpl';

const raw='^XA\r\n^CI28^FO32,32^FDAlgodão^FS^XZ\r\n^XA^FD2^FS^XZ';
const bytes=strToU8(raw);
const base64=(data:Uint8Array)=>btoa(String.fromCharCode(...data));
it('preserva bytes, acentos e ordem dos comandos no ZPL bruto e no ZIP com DANFE',()=>{
  const zip=zipSync({'ShippingLabel.txt':bytes,'DANFE.pdf':strToU8('%PDF-1.4')});
  for(const data of [bytes,zip,zipSync({'etiqueta.zpl':bytes})]){
    expect([...zplBytes(unpackZpl(base64(data)))]).toEqual([...bytes]);
  }
});
it('rejeita arquivo errado, sem final de etiqueta, ZIP ambíguo ou grande demais',()=>{
  for(const data of [strToU8('%PDF-1.4'),strToU8('^XA'),zipSync({'1.txt':bytes,'2.zpl':bytes}),
    zipSync({'1.txt':bytes,'2.zpl':strToU8(' '.repeat(300)+raw)}),
    zipSync({'big.zpl':new Uint8Array(2_000_001)}),zipSync({'danfe.pdf':bytes})]){
    expect(()=>unpackZpl(base64(data))).toThrow(/ZPL II/);
  }
});

const qr='^BQN,2,5^FDLA,{"id":"123","sender_id":7}^FS';
const label=(fields:string)=>'^XA'+fields+'^XZ';
const check=(fields:string,id='123')=>checkZplShipment(btoa(label(fields)),id);

it('confere o envio sem alterar bytes do ZIP, comandos de configuração, gráficos ou acentos',()=>{
  const original=strToU8('^XA^CI28^MCY^XZ\r\n^XA^FO1,2^FDAlgodão^FS^GFA,1,1,1,FF^FS'+qr+'^PQ1,0,1,Y^XZ\r\n');
  const encoded=unpackZpl(base64(zipSync({'ShippingLabel.txt':original,'DANFE.pdf':strToU8('%PDF-1.4')})));
  checkZplShipment(encoded,'123');
  expect([...zplBytes(encoded)]).toEqual([...original]);
});

it('aceita campos oficiais coerentes, inclusive dados hexadecimais de ^FH',()=>{
  for(const field of [
    '^FD{"shipment_id":123}^FS',
    '^FDMA,{"id":123,"hash_code":"abc"}^FS',
    '^BQN,2,4^FH\\^FDQA,\\7B\\22shipment_id\\22:\\22123\\22\\7D^FS',
    '^FH^FDHA,{"shipment_5Fid":"_31_32_33"}^FS',
    qr+'^FD{"shipment_id":"123"}^FS^PQ1,0,1,N',
  ])check(field);
  check('^FD{"shipment_id":"9007199254740993"}^FS','9007199254740993');
});

it('exige prova positiva do envio e rejeita campos inválidos ou conflitantes',()=>{
  for(const field of [
    '', '^FD123^FS', '^FDpedido 123^FS', '^GFA,1,1,1,FF^FS', '^FX{"shipment_id":"123"}^FS',
    '^FDLA,{"id":"123"}^FS', '^FD{"id":"123","hash_code":""}^FS',
    '^FD{"shipment_id":[123]}^FS','^FD{"shipment_id":"123","id":"456","sender_id":7}^FS',
    '^FD{"shipment_id":"456","shipment_id":"123"}^FS',
    '^FD{"shipment_id":123.00000000000000001}^FS',qr+'^FDLA,[{"shipment_id":456}]^FS',
    qr+'^FD{"shipment_id":"456"}^FS', qr+'^FH^FD{"shipment_id":"_34_35_36"}^FS',
    qr+'^FDLA,{"id":456,^FS', qr+'^FD{"shipment_id":null}^FS', qr.replace('^FS',''),
  ])expect(()=>check(field),field).toThrow(/envio/i);
  for(const id of ['0','-1','','0123','1.5','12a'])
    expect(()=>check('^FD{"shipment_id":"'+id+'"}^FS',id)).toThrow();
  expect(()=>check('^FD{"shipment_id":9007199254740993}^FS','9007199254740992')).toThrow();
  expect(()=>check(qr,'456')).toThrow(/divergente/);
});

it('bloqueia cópias e formatos adicionais, mesmo se o envio estiver correto',()=>{
  for(const command of ['^PQ2','^PQ1,0,2,N','^PQ1^PQ1','^PQ','^pq2','^MCN','~PH','^XFextra^FS','^CC!'])
    expect(()=>check(qr+command),command).toThrow();
  for(const extra of [qr,'^FDoutra^FS','^GFA,1,1,1,FF^FS','^GB1,1,1^FS','^SN1,1,Y^FS'])
    for(const data of [label(qr)+label(extra),label(extra)+label(qr)])
      expect(()=>checkZplShipment(btoa(data),'123'),extra).toThrow();
  for(const data of [label(label(qr)),label(qr)+'^XA',label(qr)+'lixo^XA^XZ','^XZ'+label(qr)])
    expect(()=>checkZplShipment(btoa(data),'123')).toThrow();
});

it('rejeita uma etiqueta já vista no bloco de 50 anterior',async()=>{
  vi.stubGlobal('crypto',webcrypto);
  try{
    const seen=new Set<string>();
    const pages=Array.from({length:50},(_,i)=>btoa(label(qr.replace('123',String(i+1)))));
    await checkUniqueLabels(pages,seen);
    await expect(checkUniqueLabels([pages[12]],seen)).rejects.toThrow(/repetida/);
  }finally{vi.unstubAllGlobals()}
});

it('aceita o ID do envio no QR compacto e no código de barras sem exigir sender_id ou hash_code',()=>{
  const shipment='48859464279';
  const compact='^BQN,2,5^FDLA,{"id":"'+shipment+'","t":"lm","s":"abc","a":"def"}^FS';
  for(const barcode of [compact,'^BQN,2,5^FDMA,'+shipment+'^FS','^BCN,125,N,N,N^FD>:'+shipment+'^FS',
    '^BCN,100,Y,N,N^FD'+shipment+'^FS','^BQN,2,5^FH^FDQA,{"id":"'+shipment+'"}^FS']){
    const encoded=btoa(label('^CI28^FO45,65'+barcode));
    expect(unpackZpl(encoded)).toBe(encoded);
    checkZplShipment(encoded,shipment);
    expect(()=>checkZplShipment(encoded,'48859464278')).toThrow(/envio/);
  }
  expect(()=>check('^FD'+shipment+'^FS',shipment)).toThrow();
  expect(()=>check('^BCN,120^FD'+shipment+'0^FS',shipment)).toThrow();
  expect(()=>check('^BCN,120^FD'+shipment+'^FS'+compact.replace(shipment,'48859464278'),shipment)).toThrow(/divergente/);
  expect(()=>check('^BQN,2,5^FS^FD'+shipment+'^FS',shipment)).toThrow();
});

it('separa o DANFE simplificado anexo à etiqueta do Mercado Envios sem mexer nos bytes da etiqueta',()=>{
  const key='1'.repeat(44);
  const shipping='^XA\n^MCY^CI28^FO10,20^BCN,160,N,N,N^FD>:123^FS\n'+qr+'\n^XZ\n';
  const danfe=label('^CI28^MCY^FDChave de acesso^FS^FD'+key+'^FS^BY2,,0^BCN,150,Y,N,N^FD>;'+key+
    '^FS^FDDANFE SIMPLIFICADO^FS^FDDANFE SIMPLIFICADO^FS');
  const archive=zipSync({'Etiqueta de envio.txt':strToU8(shipping+danfe),'Controle.pdf':strToU8('%PDF-1.4')});
  for(const data of [archive,strToU8(shipping+danfe)]){
    expect(shippingZpl(base64(data),'123')).toEqual({label:btoa(shipping),document:{kind:'danfe',page:btoa(danfe)}});
  }
  expect(shippingZpl(btoa(shipping),'123')).toEqual({label:btoa(shipping)});
  for(const extra of [danfe+danfe,shipping+danfe,shipping,danfe.replace(key,'2'.repeat(44)),
    danfe.replace('^XZ',qr+'^XZ'),danfe.replace('^XZ','^PQ2^XZ'),label('^FDDANFE SIMPLIFICADO^FS')])
    expect(()=>shippingZpl(btoa(shipping+extra),'123')).toThrow();
  expect(()=>shippingZpl(btoa(danfe),'123')).toThrow();
  expect(()=>shippingZpl(btoa(shipping+danfe),'456')).toThrow();
});

it('reconhece declaração de conteúdo em ZPL com acentos e preserva cada página oficial',()=>{
  const shipment=strToU8(label(qr));
  const doc=strToU8(label('^CI28^FDDECLARAÇÃO DE CONTEÚDO^FS^FDRemetente^FS^FDDestinatário^FS^FDQuantidade^FS^FDEnvio: 123^FS'));
  for(const input of [Uint8Array.from([...shipment,...doc]),zipSync({'declaração.txt':doc,'envio.zpl':shipment})]){
    expect(shippingZpl(base64(input),'123')).toEqual({label:base64(shipment),document:{kind:'declaration',page:base64(doc)}});
  }
  const hex=label('^CI28^FH^FDDeclara_C3_A7_C3_A3o de Conte_C3_BAdo^FS^FDRemetente^FS^FDDestinatario^FS^FDValor^FS');
  expect(shippingZpl(btoa(label(qr)+hex),'123').document?.page).toBe(btoa(hex));
  for(const unsafe of [qr,'^FDEnvio: 456^FS','^PQ2','^JUS','^FD! U1 getvar^FS','^BC^FD123^FS']){
    const extra=hex.replace('^XZ',unsafe+'^XZ');
    expect(()=>shippingZpl(btoa(label(qr)+extra),'123')).toThrow();
  }
  expect(()=>shippingZpl(btoa(label(qr)+hex+hex),'123')).toThrow();
});
