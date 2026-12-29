import { unzipSync } from 'fflate';

const maxBytes=2_000_000;

// The ML zpl2 endpoint can return either raw commands or a ZIP with an additional PDF.
function extract(bytes:Uint8Array){
  if(bytes[0]!==0x50||bytes[1]!==0x4b)return [bytes];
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
  return labels;
}

export function zplBytes(encoded:string){
  return Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));
}

function formats(encoded:string,limit:number){
  try{
    if(!encoded||encoded.length>Math.ceil(maxBytes/3)*4)throw Error();
    const files=extract(zplBytes(encoded));
    if(!files.length||files.length>limit)throw Error();
    return files.map(bytes=>{
      if(bytes[0]===239&&bytes[1]===187&&bytes[2]===191)bytes=bytes.subarray(3);
      if(!bytes.length||bytes.length>maxBytes)throw Error();
      // Inspect text without re-encoding the provider's graphics or code page.
      let raw='';
      for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
      if(!/^\s*\^XA/.test(raw)||!raw.trimEnd().endsWith('^XZ')||
        raw.split('^XA').length!==raw.split('^XZ').length)throw Error();
      return raw;
    });
  }catch{
    throw Error('O Mercado Livre não retornou uma etiqueta ZPL II válida para este envio.');
  }
}

export function unpackZpl(encoded:string){
  return btoa(formats(encoded,1)[0]);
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

// Only accept a simplified DANFE with a matching printed and barcoded access key.
function isDanfe(format:string){
  const commands=format.split('^').slice(1);
  if(commands.some(c=>!/^(XA|XZ|CI|MC|FO|FT|FH|FD|FS|FB|A0|GB|BY|BC)/.test(c))||
    commands.filter(c=>c.startsWith('BC')).length!==1)return false;
  const fields=[...format.matchAll(/\^FD([^^]*)\^FS/g)].map(m=>m[1].trim());
  const key=/\^BC[^^]*(?:\^FH.?)?\^FD(?:>;)?(\d{44})\^FS/.exec(format)?.[1];
  return !!key&&fields.includes(key)&&fields.some(f=>/^DANFE\s+SIMPLIFICADO$/i.test(f))&&
    fields.some(f=>/^CHAVE DE ACESSO:?$/i.test(f))&&!fields.some(f=>f.includes('{'));
}

export type ShippingDocument={kind:'declaration'|'danfe';page:string};

function declaration(format:string,shipment:string){
  // A declaration is a document, never a second shipping barcode or a copy command.
  if(/\^B(?!Y)|\^SN|\^GFA/.test(format))return false;
  const fields:string[]=[];
  const decoder=new TextDecoder(format.includes('^CI28')?'utf-8':'windows-1252');
  for(const match of format.matchAll(/(?:\^FH([^^\r\n]?)[\r\n\s]*)?\^FD([^^]*)\^FS/g)){
    const bytes=match[1]===undefined?match[2]:decodeField(match[2],match[1]||'_');
    const decoded=decoder.decode(Uint8Array.from(bytes,c=>c.charCodeAt(0)));
    const text=decoded.normalize('NFD').replace(/\p{M}/gu,'').toUpperCase().trim();
    if(text.includes('{')||text.includes('DANFE'))return false;

    fields.push(text);
  }
  const text=fields.join(' ').replace(/\s+/g,' ');
  for(const id of text.matchAll(/\b(?:ENVIO|SHIPMENT_ID)\s*[:#-]?\s*(\d+)/g)){
    if(id[1]!==shipment)return false;
  }
  return /\bDECLARACAO DE CONTEUDO\b/.test(text)&&/\bREMETENTE\b/.test(text)&&
    /\bDESTINATARIO\b/.test(text)&&/\b(DESCRICAO|IDENTIFICACAO DOS BENS|QUANTIDADE|QTD|VALOR)\b/.test(text);
}

function documentKind(raw:string,shipment:string):ShippingDocument['kind']|undefined{
  if(!raw.trimStart().startsWith('^XA')||raw.indexOf('^XZ')!==raw.trimEnd().length-3||
    raw.indexOf('^XA')!==raw.lastIndexOf('^XA'))return;
  if(isDanfe(raw))return 'danfe';
  if(declaration(raw,shipment))return 'declaration';
}

// Each ML request is for exactly one shipment. Keep the two validated pages
// together, regardless of the order of the files inside that shipment's ZIP.
export function shippingZpl(encoded:string,shipment:string):{label:string;document?:ShippingDocument}{
  const files=formats(encoded,2);
  let raw=files[0],extra=files[1];
  if(extra&&documentKind(raw,shipment))[raw,extra]=[extra,raw];
  if(!extra){
    const last=raw.lastIndexOf('^XA');
    if(last>0&&raw.slice(0,last).trimEnd().endsWith('^XZ')&&documentKind(raw.slice(last),shipment)){
      extra=raw.slice(last);
      raw=raw.slice(0,last);
    }
  }
  const label=btoa(raw);
  checkZplShipment(label,shipment);
  if(!extra)return {label};
  const kind=documentKind(extra,shipment);
  if(!kind)throw Error('Segundo documento ZPL II inválido ou divergente.');
  const page=btoa(extra);
  validatePage(page,shipment,true);
  return {label,document:{kind,page}};
}

function decodeField(arg:string,hex:string){
  return arg.replace(new RegExp('\\x'+hex.charCodeAt(0).toString(16)+'([\\da-fA-F]{2})','g'),
    (_,pair)=>String.fromCharCode(parseInt(pair,16)));
}

// Full can import multiple labels per file. Only dispatch requires one per shipment.
export function checkZplShipment(encoded:string,shipment:string){
  validatePage(encoded,shipment,false);
}

function validatePage(encoded:string,shipment:string,document:boolean){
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
        const field=hex?decodeField(arg,hex):arg;
        if(shipmentField(field,shipment,barcode))confirmed=true;
        printable=true;
      }else if(/^(SN|G[BCDES])$/.test(code)||code==='GF'&&arg.startsWith('A,')){
        printable=true;
      }else if(!(code==='MC'&&arg==='Y')&&
        !/^(CI|LH|LL|LS|LT|PW|PO|PM|FW|FO|FT|FP|FR|FB|FX|TB|CF|LR|A[0-9A-Z])$/.test(code))throw Error();
    }
    if(inside||labels!==1)throw Error();
    if(document&&confirmed)throw Error();
    if(document||confirmed)return;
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
