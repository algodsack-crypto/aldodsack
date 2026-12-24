import type { ChatAttachment } from '../../lib/chatgpt';
import credentialPattern from './credential-pattern.txt?raw';

const credential = new RegExp(credentialPattern.trim(), 'i');
const binary = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};
const textTypes = ['txt', 'md', 'csv', 'tsv', 'json', 'xml', 'log'];
export const accept = [...Object.keys(binary), ...textTypes].map(ext => '.' + ext).join(',');
export const formats = 'PNG, JPG, WebP, PDF, DOCX, XLSX, TXT, MD, CSV, TSV, JSON, XML e LOG';
export const maxBytes = 10 * 1024 * 1024;
export type PendingFile = ChatAttachment & { size: number };

function read(file: File): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = () => reject(new Error('Não foi possível ler o arquivo. Selecione-o novamente.'));
    reader.readAsArrayBuffer(file);
  });
}

function encode(bytes: Uint8Array) {
  let raw = '';
  for (let i = 0; i < bytes.length; i += 32768) raw += String.fromCharCode(...bytes.subarray(i, i + 32768));
  return btoa(raw);
}

async function prepare(file: File): Promise<PendingFile> {
  const name = file.name || 'print.png';
  if (!file.size) throw new Error('O arquivo está vazio.');
  if (name.length > 180 || /[\\/\p{Cc}\p{Cf}]/u.test(name) || credential.test(name))
    throw new Error('Renomeie o arquivo antes de anexá-lo.');
  const ext = name.split('.').pop()!.toLowerCase();
  const mime = Object.hasOwn(binary, ext) ? binary[ext as keyof typeof binary] : 'text/plain';
  if (mime === 'text/plain' && !textTypes.includes(ext))
    throw new Error('Formato não suportado. Use ' + formats + '.');
  if (mime === 'text/plain' && file.size > 100_000)
    throw new Error('Cada arquivo de texto deve ter até 100 KB.');
  const bytes = new Uint8Array(await read(file));
  if (mime === 'text/plain') {
    let data: string;
    try { data = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch { data = new TextDecoder('windows-1252').decode(bytes); }
    if (!data.trim() || data.includes('\0') || new TextEncoder().encode(data).length > 100_000)
      throw new Error('Envie texto legível de até 100 KB.');
    if (credential.test(data)) throw new Error('Remova as credenciais do arquivo antes de enviar.');
    return { name, mime, data, size: file.size };
  }
  const header = String.fromCharCode(...bytes.subarray(0, 12));
  const matches = mime === 'image/png' ? header.startsWith('\x89PNG\r\n\x1a\n')
    : mime === 'image/jpeg' ? header.startsWith('\xff\xd8\xff')
    : mime === 'image/webp' ? header.startsWith('RIFF') && header.endsWith('WEBP')
    : mime === 'application/pdf' ? header.startsWith('%PDF-')
    : header.startsWith('PK\x03\x04');
  if (!matches) throw new Error('O conteúdo do arquivo não corresponde ao formato selecionado.');
  return { name, mime, data: encode(bytes), size: file.size };
}

export async function addFiles(current: PendingFile[], incoming: File[]) {
  const all = [...current, ...incoming];
  if (all.length > 5) throw new Error('Envie no máximo 5 arquivos por mensagem.');
  if (all.reduce((total, item) => total + item.size, 0) > maxBytes)
    throw new Error('Os anexos juntos devem ter até 10 MB.');
  return [...current, ...await Promise.all(incoming.map(prepare))];
}
