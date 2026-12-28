import { test } from 'node:test';
import { rejects, strictEqual } from 'node:assert';
import { zipSync } from 'fflate';
import { labelPage } from './dispatch.ts';

test('preserva todos os bytes do ZIP e do ZPL bruto, inclusive bytes fora de UTF-8',async()=>{
  const raw=Buffer.from('\r\n^XA^FD\xff\x80\x00^FS^XZ\r\n','latin1');
  for(const bytes of [raw,Buffer.concat([Buffer.from('\ufeff'),raw]),zipSync({'Etiqueta.txt':raw})]){
    strictEqual(await labelPage(new Response(bytes),'zpl2'),Buffer.from(bytes).toString('base64'));
  }
});

test('recusa arquivos inválidos, truncados ou de outro formato',async()=>{
  const truncated=zipSync({'Etiqueta.txt':Buffer.from('^XA^XZ')}).subarray(0,-1);
  for(const body of [truncated,null,'','%PDF-1.4','<html>^XA^XZ</html>','{"error":"privado"}','PK\x03\x04','^XA^FDabc']){
    await rejects(labelPage(new Response(body),'zpl2'),{message:'invalid_label'});
  }
  await rejects(labelPage(new Response('^XA^XZ'),'pdf'),{message:'invalid_label'});
  await rejects(labelPage(new Response('privado',{status:403}),'zpl2'),{message:'label_unavailable'});
});

test('interrompe o download ao superar o limite mesmo sem Content-Length confiável',async()=>{
  let cancelled=false;
  const body=new ReadableStream({
    start(controller){
      controller.enqueue(new Uint8Array(2_000_000));
      controller.enqueue(new Uint8Array(1));
    },
    cancel(){cancelled=true},
  });
  await rejects(labelPage(new Response(body,{headers:{'Content-Length':'1'}}),'zpl2'),{message:'invalid_label'});
  strictEqual(cancelled,true);
});

test('aceita o limite exato e rejeita tamanho declarado acima do limite',async()=>{
  const raw=Buffer.alloc(2_000_000,32);
  raw.write('^XA');
  raw.write('^XZ',raw.length-3);
  strictEqual(await labelPage(new Response(raw),'zpl2'),raw.toString('base64'));
  const oversized=new Response('^XA^XZ',{headers:{'Content-Length':'2000001'}});
  await rejects(labelPage(oversized,'zpl2'),{message:'invalid_label'});
});
