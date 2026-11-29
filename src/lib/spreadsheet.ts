import { parseCsv, toCsv } from './csv';

type Format = 'csv' | 'xlsx';
type SpreadsheetRow = Record<string, unknown>;
export type SpreadsheetError = { line: number; message: string };

export async function encodeSpreadsheet(format: Format, columns: string[], rows: SpreadsheetRow[], labels:Record<string,string>={},sheetName='Catálogo') {
  const cells = rows.map(row => Object.fromEntries(columns.map(key => {
    const value = row[key];
    return [key, value == null ? '' : typeof value === 'object' ? JSON.stringify(value) : String(value)];
  })));
  const headers=columns.map(column=>labels[column]??column);
  if (format === 'csv') return new Blob(['\uFEFF',toCsv(headers, cells.map(row=>Object.fromEntries(headers.map((header,index)=>[header,row[columns[index]]]))))], { type: 'text/csv;charset=utf-8' });
  const { default: write } = await import('write-excel-file/browser');
  const data = [headers, ...cells.map(row => columns.map(key => row[key]))];
  return write(data.map(row => row.map(value => ({ type: String, value }))), { sheet: sheetName }).toBlob();
}

export async function readSpreadsheet(file: File): Promise<{ rows: Record<string,string>[]; errors: SpreadsheetError[] }> {
  if (file.size > 8_000_000) throw new Error('O arquivo excede 8 MB.');
  const buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Falha ao ler o arquivo.'));
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(file);
  });
  if (/\.csv$/i.test(file.name)) return { rows:parseCsv(new TextDecoder().decode(buffer)),errors:[] };
  if (!/\.xlsx$/i.test(file.name)) throw new Error('Selecione CSV ou XLSX.');
  const { readSheet } = await import('read-excel-file/universal');
  const [header, ...rows] = await readSheet(buffer);
  const columns = header?.map(cell => String(cell ?? '').trim().toLowerCase());
  if (!columns?.length || columns.includes('') || new Set(columns).size !== columns.length)
    throw new Error('Cabeçalho da planilha inválido.');
  const errors:SpreadsheetError[]=[];
  const parsed=rows.flatMap((row,rowIndex) => {
    if(!row.some(cell => cell!=null))return [];
    if(columns.some((key,index) => (key==='sku'||key==='ean') && typeof row[index]==='number')) {
      errors.push({line:rowIndex+2,message:'SKU e EAN devem ser células de texto para preservar zeros à esquerda.'});
      return [];
    }
    return [Object.fromEntries(columns.map((key,index) => [key,String(row[index]??'').trim()]))];
  });
  return {rows:parsed,errors};
}

export async function downloadSpreadsheet(format: Format, columns: string[], rows: SpreadsheetRow[], basename='catalogo',labels:Record<string,string>={},sheetName='Catálogo') {
  const url = URL.createObjectURL(await encodeSpreadsheet(format, columns, rows,labels,sheetName));
  const link = document.createElement('a');
  link.href = url;
  link.download = basename + '.' + format;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
