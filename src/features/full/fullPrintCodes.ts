// Preview only. These pixels never go to the RAW printer.
const patterns = (
  '212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 ' +
  '112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 ' +
  '311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 ' +
  '112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 ' +
  '313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 ' +
  '314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 ' +
  '122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 ' +
  '124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 ' +
  '114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112'
).split(' ');

export function code128(field: string) {
  const numeric = field.startsWith('>;');
  const value = numeric || field.startsWith('>:') ? field.slice(2) : field;
  if (!/^[ -~]{1,120}$/.test(value) || value.includes('>') || (numeric && !/^(\d\d)+$/.test(value)))
    throw Error('Código 128 inválido ou com troca de alfabeto não suportada.');
  const symbols = numeric ? [105,...value.match(/../g)!.map(Number)] : [104,...Array.from(value,c => c.charCodeAt(0)-32)];
  const check = symbols.reduce((sum,n,i) => sum + n*i) % 103;
  return {value, widths:[...symbols,check,106].map(n => patterns[n]).join('')};
}

// QR model 2, byte mode, versions 1–4. Equal-size blocks in these versions.
const layouts = [
  {total:26, L:[1,7], M:[1,10], Q:[1,13], H:[1,17]},
  {total:44, L:[1,10], M:[1,16], Q:[1,22], H:[1,28]},
  {total:70, L:[1,15], M:[1,26], Q:[2,18], H:[2,22]},
  {total:100, L:[1,20], M:[2,18], Q:[2,26], H:[4,16]},
];
function multiply(a:number,b:number) {
  let result = 0;
  while (b) {
    if (b & 1) result ^= a;
    a = (a << 1) ^ (a & 128 ? 0x11d : 0);
    b >>= 1;
  }
  return result;
}
function parity(data:number[], size:number) {
  const generator = [1];
  let root = 1;
  for (let i=0; i<size; i++) {
    generator.push(0);
    for (let j=i+1; j>0; j--) generator[j] ^= multiply(generator[j-1],root);
    root = multiply(root,2);
  }
  const result = [...data,...Array(size).fill(0)];
  for (let i=0; i<data.length; i++) {
    const factor = result[i];
    generator.forEach((n,j) => { result[i+j] ^= multiply(n,factor); });
  }
  return result.slice(data.length);
}

export function qr(value:string, level:'L'|'M'|'Q'|'H') {
  const bytes = [...new TextEncoder().encode(value)];
  const v = layouts.findIndex(row => row.total-row[level][0]*row[level][1] >= bytes.length+2);
  if (v < 0) throw Error('QR grande demais para a prévia local.');
  const {total,[level]:[blocks,ecc]} = layouts[v];
  const dataLength = total - blocks*ecc;
  const data = [0x40 | (bytes.length >> 4)];
  for (let i=0; i<=bytes.length; i++) data.push((((i ? bytes[i-1] : bytes.length)&15)<<4) | (bytes[i]>>4));
  for (let i=0; data.length<dataLength; i++) data.push(i%2 ? 0x11 : 0xec);
  const len = dataLength/blocks;
  const groups = Array.from({length:blocks},(_,i) => {
    const part = data.slice(i*len,(i+1)*len);
    return [...part,...parity(part,ecc)];
  });
  const stream = Array.from({length:total},(_,i) => groups[i%blocks][Math.floor(i/blocks)]);
  const n = 21 + v*4;
  const cells = Array.from({length:n},() => Array<number>(n).fill(-1));
  for (let i=0; i<n; i++) cells[6][i] = cells[i][6] = 1 - i%2;
  function square(x:number,y:number,r:number) {
    for (let j=-r; j<=r; j++) for (let i=-r; i<=r; i++) {
      const distance = Math.max(Math.abs(i),Math.abs(j));
      if (cells[y+j]?.[x+i] !== undefined) cells[y+j][x+i] = Number(r===4 ? distance!==4 && distance!==2 : distance!==1);
    }
  }
  square(3,3,4);
  square(n-4,3,4);
  square(3,n-4,4);
  if (v) square(n-7,n-7,2);
  // Format bits for mask 0, mirrored around the three finder patterns.
  const format = {L:0x77c4,M:0x5412,Q:0x355f,H:0x1689}[level];
  for (let i=0; i<15; i++) {
    const bit = (format >> i)&1;
    if (i<8) cells[i<6 ? i : i+1][8] = cells[8][n-i-1] = bit;
    else cells[8][i===8 ? 7 : 14-i] = cells[n-15+i][8] = bit;
  }
  cells[n-8][8] = 1;
  let offset = 0, up = true;
  for (let x=n-1; x>0; x-=2) {
    if (x===6) x--;
    for (let i=0; i<n; i++) {
      const y = up ? n-1-i : i;
      for (const col of [x,x-1]) if (cells[y][col]===-1) {
        const bit = (stream[offset>>3] >> (7-offset%8))&1;
        cells[y][col] = bit ^ Number((col+y)%2===0);
        offset++;
      }
    }
    up = !up;
  }
  return cells;
}
