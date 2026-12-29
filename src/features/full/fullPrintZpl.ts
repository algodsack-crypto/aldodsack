import { unpackZpl } from '../orders/zpl';
import { requireBoxes, type Job, type LabelKind, type Plan } from './printManifest';
import { code128, qr } from './fullPrintCodes';

type Draw = (c:CanvasRenderingContext2D) => void;
type Label = { raw:string; codes:string[]; render:()=>string };

function invalid(): never { throw Error('ZPL inválido ou incompatível com a prévia segura. Confira o arquivo original do Mercado Livre.'); }

function parse(raw:string): Label {
  const fields = raw.trim().split('^');
  if (fields.length > 1024 || fields.shift() !== '' || fields.shift()?.trimEnd() !== 'XA' || fields.pop() !== 'XZ') invalid();
  const draws:Draw[] = [], codes:string[] = [];
  let width = 0, height = 0, right = 0, bottom = 0;
  let codeRight = 0, codeBottom = 0;
  let x = 0, y = 0, homeX = 0, homeY = 0, baseline = false;
  let defaultH = 28, defaultW = 28, h = defaultH, w = defaultW;
  let module = 2, barH = 80, utf8 = false, hex = '', fieldDone = false;
  let barcode: {type:'qr'; scale:number} | {type:'bar'; height:number; caption:boolean} | undefined;
  function bounds(left:number,top:number,dx:number,dy:number,code=false) {
    if (left<0 || top<0 || dx<=0 || dy<=0) invalid();
    if (code) {
      codeRight = Math.max(codeRight,left+dx);
      codeBottom = Math.max(codeBottom,top+dy);
    }
    right = Math.max(right,left+dx);
    bottom = Math.max(bottom,top+dy);
  }
  for (const token of fields) {
    const op = token.slice(0,2);
    const arg = token.slice(2).trimEnd();
    if (op==='FS' && !arg) {
      if (barcode || hex) invalid();
      h = defaultH; w = defaultW; fieldDone = false; baseline = false;
      continue;
    }
    if (fieldDone || (barcode && op!=='FH' && op!=='FD') || (hex && op!=='FD')) invalid();
    if (op==='FX') continue;
    if (op==='CI' && /^(28|27|0)$/.test(arg)) { utf8 = arg==='28'; continue; }
    if (op==='PQ' && /^1(,0,1,[YN])?$/.test(arg)) continue;
    if (op==='PW' || op==='LL') {
      if (!/^[1-9]\d{0,3}$/.test(arg)) invalid();
      if (op==='PW') width = +arg; else height = +arg;
      continue;
    }
    if (op==='LH' || op==='FO' || op==='FT') {
      if (!/^\d{1,4},\d{1,4}(,0)?$/.test(arg)) invalid();
      const [a,b] = arg.split(',').map(Number);
      if (op==='LH') { homeX = a; homeY = b; }
      else { x = a + homeX; y = b + homeY; baseline = op==='FT'; }
      continue;
    }
    if (op==='A0' || op==='CF') {
      if (!(op==='A0' ? /^N?,[1-9]\d{0,2}(,\d{0,3})?$/ : /^0,[1-9]\d{0,2}(,\d{0,3})?$/).test(arg)) invalid();
      const [,a,b] = arg.split(',');
      h = +a; w = Number(b) || h;
      if (op==='CF') { defaultH = h; defaultW = w; }
      continue;
    }
    if (op==='BY' && /^[1-9](,(?:[23](?:\.\d)?)?(,[1-9]\d{0,3})?)?$/.test(arg)) {
      module = +arg[0]; barH = Number(arg.split(',')[2]) || barH;
      continue;
    }
    if (op==='BC' && /^N?(,\d{0,4}(,[YN]?(,N?(,N?(,N?)?)?)?)?)?$/.test(arg)) {
      const [,size,caption] = arg.split(',');
      barcode = {type:'bar',height:Number(size)||barH,caption:caption!=='N'};
      continue;
    }
    if (op==='BQ' && /^N,2,[1-9]$/.test(arg)) { barcode = {type:'qr',scale:+arg[4]}; continue; }
    if (op==='FH' && /^[_\\]?$/.test(arg)) { hex = arg || '_'; continue; }

    const left = x, origin = y, size = h, stretch = w/h;
    if (op==='GB' && /^\d{1,4},\d{1,4},[1-9]\d{0,3}(,B(,0)?)?$/.test(arg)) {
      const [a,b,t] = arg.split(',').map(Number);
      const dx = Math.max(a,t), dy = Math.max(b,t), top = baseline ? y-dy : y;
      bounds(left,top,dx,dy);
      draws.push(c => {
        if (2*t >= Math.min(dx,dy)) c.fillRect(left,top,dx,dy);
        else { c.lineWidth = t; c.strokeRect(left+t/2,top+t/2,dx-t,dy-t); }
      });
    } else if (op==='GF') {
      const match = /^A,(\d{1,6}),(\d{1,6}),(\d{1,5}),([0-9A-Fa-f\r\n]+)$/.exec(arg);
      if (!match || match[1]!==match[2] || !+match[3] || +match[2]%+match[3]) invalid();
      const pixels = match[4].replace(/[\r\n]/g,'');
      if (pixels.length!==2*+match[2]) invalid();
      const dx = +match[3]*8, dy = +match[2]/+match[3], top = baseline ? y-dy : y;
      bounds(left,top,dx,dy);
      draws.push(c => {
        for (let i=0; i<pixels.length; i++) {
          const bits = parseInt(pixels[i],16);
          for (let j=0; j<4; j++) if (bits & (8>>j)) c.fillRect(left+(4*i+j)%dx,top+Math.floor(4*i/dx),1,1);
        }
      });
    } else if (op==='FD') {
      let data = token.slice(2);
      if (!data || data.length>4096) invalid();
      if (hex) {
        const parts = data.split(hex);
        data = parts.shift()!;
        for (const part of parts) {
          if (!/^[a-f0-9]{2}/i.test(part)) invalid();
          data += String.fromCharCode(parseInt(part.slice(0,2),16)) + part.slice(2);
        }
        hex = '';
      }
      if (utf8) data = new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(data,c => c.charCodeAt(0)));
      if (/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/.test(data)) invalid();
      if (barcode?.type==='bar') {
        const {value,widths} = code128(data);
        codes.push(value);
        const {height:dy,caption} = barcode;
        const top = baseline ? origin-dy : origin, unit = module;
        const dx = [...widths].reduce((sum,n) => sum + +n*unit,0);
        bounds(left,top,dx,dy,true);
        if (caption) bottom = Math.max(bottom,top+dy+size+4);
        draws.push(c => {
          let pos = left;
          for (let i=0; i<widths.length; i++) {
            const width = +widths[i]*unit;
            if (i%2===0) c.fillRect(pos,top,width,dy);
            pos += width;
          }
          if (caption) {
            c.font = size+'px Arial'; c.textAlign = 'center';
            c.fillText(value,left+dx/2,top+dy+size,dx); c.textAlign = 'left';
          }
        });
      } else if (barcode?.type==='qr') {
        if (!/^[LMQH]A,[\x20-\x7e]+$/.test(data)) invalid();
        codes.push(data.slice(3));
        const cells = qr(data.slice(3),data[0] as 'L'|'M'|'Q'|'H');
        const unit = barcode.scale, side = cells.length*unit, top = baseline ? origin-side : origin;
        bounds(left,top,side,side,true);
        draws.push(c => cells.forEach((row,j) => row.forEach((on,i) => {
          if (on) c.fillRect(left+i*unit,top+j*unit,unit,unit);
        })));
      } else {
        const top = baseline ? origin-size : origin;
        bounds(left,top,Math.min(812,Math.ceil(data.length*w*0.57)),size);
        draws.push(c => {
          c.save(); c.translate(left,top); c.scale(stretch,1);
          c.font = size+'px Arial'; c.fillText(data,0,size*0.85); c.restore();
        });
      }
      barcode = undefined;
    } else throw Error('Comando ZPL não suportado na prévia segura: ^' + op);
    fieldDone = true;
  }
  if (fieldDone || hex || barcode || !codes.length) invalid();
  width ||= Math.max(320,right+16);
  height ||= bottom+16;
  if (width<codeRight || height<codeBottom || width>2048 || height>4096 || width*height>5000000) invalid();
  return {raw:btoa(raw),codes,render() {
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    const c = canvas.getContext('2d');
    if (!c) throw Error('Canvas indisponível para a prévia.');
    c.fillStyle = '#fff'; c.fillRect(0,0,width,height); c.fillStyle = '#000';
    for (const draw of draws) draw(c);
    const png = canvas.toDataURL('image/png');
    if (!png.startsWith('data:image/png;base64,')) invalid();
    return png.slice(png.indexOf(',')+1);
  }};
}

export async function labelJob(plan:Plan, kind:LabelKind, files:File[]): Promise<Job> {
  if (kind==='volume') requireBoxes(plan);
  if (!files.length || files.length>500 || files.reduce((sum,file) => sum+file.size,0)>16_000_000)
    throw Error('Selecione até 500 arquivos ZPL originais, total de até 16 MB.');
  const targets = kind==='volume' ? plan.volumes.map(box => ({name:box.code, keys:[box.code], qty:1})) :
    plan.products.map(({product:p,qty}) => {
      if (p.restricted) throw Error('Confira os produtos restritos antes de etiquetar.');
      return {name:[p.sku,p.title,p.variation,p.inventory || p.barcode].filter(Boolean).join(' · '),
        keys:[p.inventory,p.barcode], qty};
    });
  const owners = new Map<string,number>();
  targets.forEach(({keys},i) => {
    for (const key of keys) if (key && key.trim()===key) {
      const prev = owners.get(key);
      owners.set(key,prev===undefined || prev===i ? i : -1);
    }
    if (!keys.some(Boolean)) throw Error('Produto sem código de barras ou inventário. Confira o cadastro.');
  });
  const found = new Map<number,{label:Label; copies:number}>();
  let count = 0;
  for (const file of files) {
    if (!/\.(zpl2?|txt|prn)$/i.test(file.name) || !file.size || file.size>2_000_000)
      throw Error('Use arquivos ZPL, ZPL2, TXT ou PRN de até 2 MB cada.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (bytes[0]===0x50 && bytes[1]===0x4b) invalid();
    let binary = '';
    for (let i=0; i<bytes.length; i+=16384) binary += String.fromCharCode(...bytes.subarray(i,i+16384));
    if (/[~\x00-\x08\x0b\x0c\x0e-\x1f\x7f]|!\s*U1/i.test(binary)) invalid();
    const raw = atob(unpackZpl(btoa(binary)));
    const blocks = /[ \r\n\t]*\^XA[\s\S]*?\^XZ[ \r\n\t]*/gy;
    let offset = 0;
    while (offset<raw.length) {
      const match = blocks.exec(raw);
      if (!match || ++count>10000) invalid();
      offset = blocks.lastIndex;
      const label = parse(match[0]);
      const index = owners.get(label.codes[0]);
      if (index===undefined || index<0 || label.codes.some(code => owners.get(code)!==index))
        throw Error('Código ausente, ambíguo ou divergente da remessa. Confira a etiqueta e a variação.');
      const previous = found.get(index);
      if (previous && (kind==='volume' || atob(previous.label.raw).trim()!==match[0].trim()))
        throw Error('Volume duplicado ou etiquetas diferentes para o mesmo produto.');
      const copies = (previous?.copies ?? 0)+1;
      if (copies>targets[index].qty) throw Error('Mais etiquetas do que unidades previstas.');
      found.set(index,{label:previous?.label ?? label,copies});
    }
  }
  let total = 0;
  const runs = targets.map(({name,qty},i) => {
    const entry = found.get(i);
    if (!entry || (entry.copies!==1 && entry.copies!==qty)) throw Error('Lote incompleto. Confira as etiquetas de ' + name + '.');
    total += qty;
    return {end:total, name, label:entry.label};
  });
  const at = (i:number) => runs.find(row => row.end>i)!;
  return {kind,total,originals:runs.map(row => row.label.raw),name:i => at(i).name,page:i => at(i).label.raw,image:i => at(i).label.render()};
}
