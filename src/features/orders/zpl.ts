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
    new TextDecoder().decode(data.subarray(0,256)).includes('^XA'));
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

// Some ML labels include the shipment in a JSON field inside the QR code.
// Other formats (including graphics) still rely on the API shipment/order checks.
export function checkZplShipment(encoded:string,shipment:string){
  for(const field of atob(encoded).matchAll(/\^FD(?:[LMQH]A,)?(\{[^\^]*\})\s*\^FS/g)){
    let qr;
    try{qr=JSON.parse(field[1])}catch{continue}
    const id=qr.shipment_id??(qr.sender_id!=null||qr.hash_code!=null?qr.id:null);
    if(id!=null&&String(id)!==shipment)throw Error('Etiqueta divergente. Confira o envio '+shipment+' no Mercado Livre.');
  }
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
