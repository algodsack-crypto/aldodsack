import { expect,test } from 'vitest';
import { encodeSpreadsheet } from './spreadsheet';

test('CSV exportado usa BOM, cabeçalhos estáveis e preserva centavos inteiros',async()=>{
  const blob=await encodeSpreadsheet('csv',['channel','total_minor'],[{channel:'ML',total_minor:1234}],{channel:'Canal',total_minor:'Total (centavos)'});
  const text=await new Promise<string>((resolve,reject)=>{const reader=new FileReader();reader.onerror=()=>reject(reader.error);reader.onload=()=>resolve(String(reader.result));reader.readAsText(blob)});
  expect(text.charCodeAt(0)).toBe(0xfeff); expect(text).toContain('Canal;Total (centavos)'); expect(text).toContain('ML;1234');
});
