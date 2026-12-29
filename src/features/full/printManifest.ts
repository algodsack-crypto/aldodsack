import { zebraJobSize } from '../../lib/printLimits';
import type { Box, Item, Shipment } from './types';

export const titles = {
  picking: 'Separação', summary: 'Resumo', check: 'Conferência por caixa',
  product: 'Etiquetas de produto', volume: 'Etiquetas de volume',
};
export type SheetKind = 'picking' | 'summary' | 'check';
export type LabelKind = 'product' | 'volume';
export type Kind = keyof typeof titles;
type Product = Pick<Item, 'id'|'sku'|'title'|'variation'|'inventory'|'barcode'|'mlb'|'variant'|'restricted'>;
type Row = { product: Product; qty: number; checked: number; received: number };
type Volume = Box & { rows: Row[] };
export type Plan = {
  id: string; reference: string; center: string; appointment: string; status: string;
  products: Row[]; volumes: Volume[]; units: number; unassigned: number;
};

export function printPlan(shipment: Shipment, items: Item[]): Plan {
  const {id, reference, center, appointment, status, lines, boxes} = shipment;
  if (!id.trim() || status === 'cancelled') throw Error('Remessa inválida ou cancelada.');
  if (!lines.length) throw Error('Adicione produtos à remessa para imprimir.');
  const catalog = new Map<string, Product>();
  const used = new Set(lines.map(line => line.id));
  for (const item of items) {
    if (!used.has(item.id)) continue;
    const {id, sku, title, variation, inventory, barcode, mlb, variant, restricted} = item;
    if (!mlb || id !== mlb + ':' + variant || catalog.has(id)) throw Error('Produto ou variação ambígua. Confira o cadastro.');
    catalog.set(id, {id, sku, title, variation, inventory, barcode, mlb, variant, restricted});
  }
  const volumes = new Map<string, Volume>();
  for (const box of boxes) {
    if (!box.code || box.code.trim() !== box.code || volumes.has(box.code)) throw Error('Código de caixa vazio ou repetido.');
    if ([box.weight,box.length,box.width,box.height].some(n => !Number.isFinite(n) || n < 0)) throw Error('Peso ou medidas inválidas.');
    volumes.set(box.code, {...box, rows: []});
  }
  // Preserve first occurrence in the shipment, independently of catalog and file order.
  const products = new Map<string, Row>();
  const pairs = new Set<string>();
  let units = 0, unassigned = 0;
  for (const line of lines) {
    const {id, box, qty, checked, received} = line;
    const product = catalog.get(id);
    if (!product) throw Error('Produto da remessa ausente no catálogo.');
    if (![qty,checked,received].every(n => Number.isSafeInteger(n) && n >= 0) ||
      !qty || received > checked || checked > qty || !Number.isSafeInteger(units + qty)) throw Error('Quantidade inválida na remessa.');
    const volume = volumes.get(box);
    if (box && !volume) throw Error('Caixa não cadastrada na remessa.');
    const pair = JSON.stringify([box,id]);
    if (pairs.has(pair)) throw Error('Linha repetida. Consolide as quantidades por produto e caixa.');
    pairs.add(pair);
    if (!volume) unassigned += qty;
    else volume.rows.push({product, qty, checked, received});
    const total = products.get(id) ?? {product, qty: 0, checked: 0, received: 0};
    total.qty += qty;
    total.checked += checked;
    total.received += received;
    if (!Number.isSafeInteger(total.received)) throw Error('Quantidade recebida inválida.');
    products.set(id, total);
    units += qty;
  }
  const order = new Map([...products.keys()].map((id,i) => [id,i]));
  for (const v of volumes.values()) v.rows.sort((a,b) => order.get(a.product.id)! - order.get(b.product.id)!);
  return {id, reference, center, appointment, status, products:[...products.values()], volumes:[...volumes.values()], units, unassigned};
}

export function requireBoxes(plan: Plan) {
  if (plan.unassigned || !plan.volumes.length || plan.volumes.some(box => !box.rows.length))
    throw Error('Distribua todas as unidades e confira as caixas vazias.');
}

export type Job = { kind: Kind; total: number; originals?:string[]; name: (index:number) => string; page: (index:number) => string; image: (index:number) => string };
export type Progress = { sent: number; pending?: number };

// The native command counts base64 characters. Persist the uncertain interval before each Windows job.
export async function enqueue(job: Job, start: number, end: number,
  send: (kind:'label'|'sheet', pages:string[]) => Promise<void>, current: () => boolean,
  save: (progress:Progress) => void) {
  const label = job.kind === 'product' || job.kind === 'volume';
  const kind = label ? 'label' : 'sheet';
  if (![start,end].every(Number.isSafeInteger) || start < 0 || end > job.total || start >= end) throw Error('Intervalo inválido.');
  const limit = (label ? 40 : 48) * 1024 * 1024;
  if (!current()) return;
  await send(kind, []);
  while (start < end && current()) {
    const pages: string[] = [];
    let size = 0;
    while (start + pages.length < end && pages.length < (label ? zebraJobSize : 10)) {
      const page = job.page(start + pages.length);
      if (!page || page.length > 8 * 1024 * 1024) throw Error('Arquivo inválido ou acima do limite de impressão.');
      if (size + page.length > limit) break;
      size += page.length;
      pages.push(page);
    }
    save({sent:start, pending:start + pages.length});
    await send(kind, pages);
    start += pages.length;
    save({sent:start});
  }
}
