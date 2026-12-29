import { unzipSync } from 'fflate';

const maxBytes=2_000_000;

// The ML zpl2 endpoint can return either raw commands or a ZIP with an additional PDF.
function extract(bytes:Uint8Array){
  if(bytes[0]!==0x50||bytes[1]!==0x4b)return bytes;
  const names=new Set<string>();
  let expanded=0;
  const files=unzipSync(bytes,{filter:entry=>{
    if(!/\.(txt|zpl2?|prn)$/i.test(entry.name))return false;
    expanded+=entry.originalSize;
    if(names.has(entry.name)||names.size>=8||expanded>maxBytes)throw Error('zip_limit');
    names.add(entry.name);
    return true;
  }});
  const labels=Object.values(files).filter(data=>data.length<=maxBytes&&
    new TextDecoder().decode(data).includes('^XA'));
  if(labels.length!==1)throw Error('ambiguous_label');
  return labels[0];
}

export function zplBytes(encoded:string){
  return Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
}

export function unpackZpl(encoded:string){
  try{
    if(!encoded||encoded.length>Math.ceil(maxBytes/3)*4)throw Error();
    let bytes=extract(zplBytes(encoded));
    if(bytes[0]===239&&bytes[1]===187&&bytes[2]===191)bytes=bytes.subarray(3);
    if(!bytes.length||bytes.length>maxBytes)throw Error();
    // Keep the provider's code page, graphics and delimiters intact.
    let raw='';
    for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
    if(!/^\s*\^XA/.test(raw)||!raw.trimEnd().endsWith('^XZ')||
      raw.split('^XA').length!==raw.split('^XZ').length)throw Error();
    return btoa(raw);
  }catch{
    throw Error('O Mercado Livre não retornou uma etiqueta ZPL II válida para este envio.');
  }
}

function positiveId(value:unknown){
  return typeof value==='string'?/^[1-9]\d*$/.test(value):
    typeof value==='number'&&Number.isSafeInteger(value)&&value>0;
}

// Only match a whole barcode payload, never a substring of an address or order number.
function shipmentField(field:string,shipment:string,barcode:string){
  const json=field.trim().replace(/^[LMQH]A,\s*/,'');
  if(barcode==='BC'&&field.trim().replace(/^>(?:9|:|;)/,'')===shipment)return true;
  if(barcode==='BQ'&&positiveId(json)){
    if(json!==shipment)throw Error();
    return true;
  }
  if(!json.startsWith('{')){
    if(/"(shipment_id|sender_id|hash_code)"\s*:/.test(json))throw Error();
    return false;
  }
  // Reject fractional or exponential numbers before JSON.parse can round them to an ID.
  if(json.length>4096||/"\s*:\s*-?\d+[.eE]/.test(json))throw Error();
  const qr=JSON.parse(json);
  // ML uses flat objects. JSON.parse alone silently discards duplicate keys.
  if(json.match(/"(?:[^"\\]|\\.)*"\s*:/g)?.length!==Object.keys(qr).length)throw Error();
  const marked=barcode==='BQ'||positiveId(qr.sender_id)||typeof qr.hash_code==='string'&&qr.hash_code.trim().length>0;
  if(!Object.hasOwn(qr,'shipment_id')&&(!marked||!Object.hasOwn(qr,'id')))throw Error();
  for(const key of ['shipment_id','id']){
    if(Object.hasOwn(qr,key)&&(!positiveId(qr[key])||String(qr[key])!==shipment))throw Error();
  }
  return true;
}

// Mercado Envios may append a DANFE SIMPLIFICADO to the shipping label in
// the same .txt. Discard only a distinct trailing fiscal format with a matching
// printed access key and Code 128. Unknown or extra labels must still fail.
function isDanfe(format:string){
  const commands=format.split('^').slice(1);
  if(commands.some(c=>!/^(XA|XZ|CI|MC|FO|FT|FH|FD|FS|FB|A0|GB|BY|BC)/.test(c))||
    commands.filter(c=>c.startsWith('BC')).length!==1)return false;
  const fields=[...format.matchAll(/\^FD([^^]*)\^FS/g)].map(m=>m[1].trim());
  const key=/\^BC[^^]*(?:\^FH.?)?\^FD(?:>;)?(\d{44})\^FS/.exec(format)?.[1];
  return !!key&&fields.includes(key)&&fields.some(f=>/^DANFE\s+SIMPLIFICADO$/i.test(f))&&
    fields.some(f=>/^CHAVE DE ACESSO:?$/i.test(f))&&!fields.some(f=>f.includes('{'));
}

export function shippingZpl(encoded:string,shipment:string){
  const raw=atob(unpackZpl(encoded));
  const last=raw.lastIndexOf('^XA');
  const prefix=raw.slice(0,last);
  const appendix=raw.slice(last);
  const separate=prefix.trimEnd().endsWith('^XZ')&&appendix.indexOf('^XZ')===appendix.trimEnd().length-3&&isDanfe(appendix);
  const label=btoa(separate?prefix:raw);
  checkZplShipment(label,shipment);
  return label;
}

// Full can import multiple labels per file. Only dispatch requires one per shipment.
export function checkZplShipment(encoded:string,shipment:string){
  try{
    if(!positiveId(shipment)||encoded.length>Math.ceil(maxBytes/3)*4)throw Error();
    const raw=atob(encoded);
    if(raw.length>maxBytes||/[~\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|!\s*U1/i.test(raw))throw Error();
    const commands=raw.split('^');
    if(commands[0].trim())throw Error();
    let inside=false,printable=false,quantity=false,confirmed=false;
    let blocks=0,labels=0,hex='',barcode='';
    for(let i=1;i<commands.length;i++){
      const code=commands[i].slice(0,2),arg=commands[i].slice(2).trim();
      if(code==='XA'&&!inside&&!arg){inside=true;continue}
      if(!inside)throw Error();
      if(code==='XZ'&&!arg){
        if(printable)labels++;
        if(++blocks>100||labels>1)throw Error();
        inside=printable=false;
        hex=barcode='';
      }else if(code==='PQ'){
        if(quantity||!/^1(,0,1,[YN])?$/.test(arg))throw Error();
        quantity=true;
      }else if(code==='FH'){
        if(hex||!/^[!-~]?$/.test(arg))throw Error();
        hex=arg||'_';
      }else if(code==='FS'&&!arg){
        hex=barcode='';
      }else if(/^B[0-9A-Z]$/.test(code)){
        // ^BY sets dimensions. It does not select a barcode symbology.
        if(code!=='BY')barcode=code;
      }else if(code==='FD'){
        if(commands[i+1]?.slice(0,2)!=='FS')throw Error();
        // Decode ^FH only for inspection. The original bytes go to WritePrinter.
        const field=hex?arg.replace(new RegExp('\\x'+hex.charCodeAt(0).toString(16)+'([\\da-fA-F]{2})','g'),
          (_,pair)=>String.fromCharCode(parseInt(pair,16))):arg;
        if(shipmentField(field,shipment,barcode))confirmed=true;
        printable=true;
      }else if(/^(SN|G[BCDES])$/.test(code)||code==='GF'&&arg.startsWith('A,')){
        printable=true;
      }else if(!(code==='MC'&&arg==='Y')&&
        !/^(CI|LH|LL|LS|LT|PW|PO|PM|FW|FO|FT|FP|FR|FB|FX|TB|CF|LR|A[0-9A-Z])$/.test(code))throw Error();
    }
    if(inside||labels!==1)throw Error();
    if(confirmed)return;
  }catch{
    throw Error('Etiqueta ZPL II inválida ou divergente. Confira o envio no Mercado Livre.');
  }
  throw Error('Não foi possível identificar o envio no código da etiqueta ZPL II. Confira a etiqueta no Mercado Livre.');
}

// Keep only digests between Windows jobs, not the entire day's ZPL.
export async function checkUniqueLabels(pages:string[],seen=new Set<string>()){
  const encoder=new TextEncoder();
  for(const page of pages){
    const hash=await crypto.subtle.digest('SHA-256',encoder.encode(page));
    const key=String.fromCharCode(...new Uint8Array(hash));
    if(seen.has(key))throw Error('Etiqueta repetida em envios diferentes. Confira o lote no Mercado Livre.');
    seen.add(key);
  }
}
