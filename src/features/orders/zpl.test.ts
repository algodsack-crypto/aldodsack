import {zipSync,strToU8} from 'fflate';
import {expect,it} from 'vitest';
import {unpackZpl,zplBytes} from './zpl';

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
    zipSync({'big.zpl':new Uint8Array(2_000_001)}),zipSync({'danfe.pdf':bytes})]){
    expect(()=>unpackZpl(base64(data))).toThrow(/ZPL II/);
  }
});
