import { pickingPdf } from './pickingPdf';

export type PickingBlock = {
  number: number;
  shipment: string;
  pack: string | null;
  buyer: string;
  orders: string[];
  items: { title: string; quantity: number; sku: string; variation: string[] }[];
};

const scale = 150 / 72;
const margin = 30;
const pixels = { width: 1240, height: 1754 };
const width = pixels.width / scale - 2 * margin;
const clientWidth = width * 0.36;
const qtyWidth = width * 0.10;
const productWidth = width - clientWidth - qtyWidth;
const qtyX = margin + clientWidth + qtyWidth / 2;
const productX = margin + clientWidth + qtyWidth;
const inset = 8;
const top = 112;
const leading = 14;
const capacity = 48; // Linhas de 14 pt entre o cabeçalho e o rodapé.
const ink = '#000000', muted = '#444444', rule = '#BDBDBD';

type Line = { text: string; size: number; bold?: boolean; color?: string };
type Row = { lines: Line[]; quantity?: number; height: number };
type Section = { position: number; client: Line[]; rows: Row[]; height: number; background: string };

function font(line: Line) {
  return (line.bold ? 'bold ' : '') + line.size + 'px Arial, sans-serif';
}

function wrap(ctx: CanvasRenderingContext2D, line: Line, column: number): Line[] {
  const limit = column - 2 * inset;
  ctx.font = font(line);
  const fits = (value: string) => ctx.measureText(value).width <= limit;
  const result: Line[] = [];
  let current = '';
  for (const word of line.text.trim().split(/\s+/)) {
    if (current && fits(current + ' ' + word)) {
      current += ' ' + word;
      continue;
    }
    if (current) result.push({ ...line, text: current });
    current = word;
    if (fits(word)) continue;
    current = '';
    for (const { segment } of new Intl.Segmenter('pt-BR').segment(word)) {
      if (current && !fits(current + segment)) {
        result.push({ ...line, text: current });
        current = '';
      }
      current += segment;
    }
  }
  if (current) result.push({ ...line, text: current });
  return result;
}

function description(title: string) {
  return title.replace(/(^|\s)c\/\s+/gi, '$1com ')
    .replace(/(^|\s)(\d+(?:[.,]\d+)?(?:[xX×]\d+(?:[.,]\d+)?)*)\s*(mm|cm|m|kg|g|ml|l)(?=\s|$)/gi,
      (_, space, value, unit) => space + value.replace(/[xX×]/g, ' $& ') + ' ' + unit);
}

function paginate(ctx: CanvasRenderingContext2D, blocks: PickingBlock[], allowContinuation: boolean) {
  const pages: Section[][] = [];
  let used = 0;
  blocks.forEach((block, index) => {
    const number = String(block.number).padStart(3, '0');
    const contact = [
      { text: number + '. ' + block.buyer, size: 10.5, bold: true },
      { text: block.shipment && 'Envio: ' + block.shipment, size: 9.5 },
      { text: block.pack ? 'Pack ID: ' + block.pack : '', size: 9.5 },
    ].flatMap(line => wrap(ctx, line, clientWidth));
    const codes = block.orders.flatMap(text => wrap(ctx, { text, size: 8.5, color: muted }, clientWidth));
    // Se o próprio cadastro exceder a coluna, pagina seus dados junto com os códigos.
    const repeat = contact.length < capacity - 2 ? contact : [];
    const details = repeat.length ? codes : [...contact, ...codes];
    let nextDetail = 0;

    const sections: Section[] = [];
    function nextSection() {
      if (sections.length && !allowContinuation) {
        throw new Error(`O envio da posição ${block.number} não cabe em uma única folha A4.`);
      }
      const background = index % 2 ? '#F5F5F5' : '#FFFFFF';
      const client = [...repeat];
      if (sections.length) client.unshift({ text: repeat.length ? 'Continuação' : number + ' · Continuação', size: 9, bold: true });
      const space = capacity - 1 - client.length;
      if (nextDetail < details.length) {
        client.push(...details.slice(nextDetail, nextDetail + space));
        nextDetail += space;
      } else if (details.length <= space) client.push(...details);
      const section: Section = { position: block.number, client, rows: [], height: 0, background };
      sections.push(section);
      return section;
    }

    let section = nextSection();
    for (const item of block.items) {
      const lines = [
        { text: description(item.title), size: 10.5, bold: true },
        ...item.variation.map(text => ({ text, size: /^cor\b/i.test(text) ? 9.5 : 8.5 })),
        { text: item.sku && 'SKU: ' + item.sku, size: 8.5, color: muted },
      ].flatMap(line => wrap(ctx, line, productWidth));

      // Só fragmenta um item quando nem uma folha vazia comporta o texto.
      let offset = 0;
      do {
        const continued = offset > 0;
        const chunk = lines.slice(offset, offset + capacity - (continued ? 2 : 1));
        offset += chunk.length;
        if (continued) chunk.unshift({ text: 'Continuação do item', size: 9, bold: true });
        const height = Math.max(3, chunk.length) + 1;
        if (section.height + height > capacity) section = nextSection();
        section.rows.push({ lines: chunk, quantity: continued ? undefined : item.quantity, height });
        section.height += height;
      } while (offset < lines.length);
    }
    while (nextDetail < details.length) nextSection();

    for (const part of sections) {
      part.height = Math.max(part.height, part.client.length + 1);
      if (!pages.length || sections.length > 1 || used + part.height > capacity) {
        pages.push([]);
        used = 0;
      }
      pages[pages.length - 1].push(part);
      used += part.height;
    }
  });
  return pages;
}

export function pickingSheets(blocks: PickingBlock[]): string[] {
  return render(blocks, true).pages;
}

type OutputFormat = 'png' | 'pdf' | 'layout';

export function pickingOutput(blocks: PickingBlock[], format: OutputFormat = 'png'): { pages: string[]; positions: number[][] } {
  const seen = new Set<number>();
  for (const block of blocks) {
    if (seen.has(block.number)) throw new Error(`Posição ${block.number} duplicada no lote.`);
    seen.add(block.number);
  }
  return render(blocks, false, format);
}

function render(blocks: PickingBlock[], allowContinuation: boolean, format: OutputFormat = 'png') {
  if (!blocks.length) return { pages: [], positions: [] };
  const canvas = document.createElement('canvas');
  canvas.width = pixels.width;
  canvas.height = pixels.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas indisponível para a lista de separação.');
  ctx.scale(scale, scale);
  ctx.lineWidth = 1;
  ctx.strokeStyle = ink;

  let orders = 0, lines = 0, units = 0;
  for (const block of blocks) {
    orders += block.orders.length;
    lines += block.items.length;
    for (const item of block.items) units += item.quantity;
  }
  const summary = [
    orders === 1 ? '1 pedido' : orders + ' pedidos',
    lines === 1 ? '1 linha de produto' : lines + ' linhas de produtos',
    units === 1 ? '1 unidade de venda' : units + ' unidades de venda',
  ].join(' · ');
  const pages = paginate(ctx, blocks, allowContinuation);

  const positions = pages.map(page => page.map(section => section.position));
  if (format === 'layout') return { pages: [], positions };

  const print = (line: Line, x: number, y: number, align: CanvasTextAlign = 'left', limit = width) => {
    ctx.font = font(line);
    ctx.fillStyle = line.color ?? ink;
    ctx.textAlign = align;
    ctx.fillText(line.text, x, y, limit);
  };
  const band = (y: number, height: number, color: string, x = margin) => {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, margin + width - x, height);
  };
  const images = pages.map((page, index) => {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width / scale, canvas.height / scale);
    print({ text: 'Controle de pedidos', size: 21, bold: true }, margin, 44);
    const pageNumber = { text: String(index + 1), size: 22, bold: true };
    const right = margin + width;
    ctx.font = font(pageNumber);
    const divider = right - Math.max(26, ctx.measureText(pageNumber.text).width) - 10;
    print({ text: 'Mercado Livre', size: 13, bold: true }, divider - 10, 42, 'right');
    ctx.fillStyle = rule;
    ctx.fillRect(divider, 27, 1, 20);
    print(pageNumber, right, 45, 'right');
    print({ text: summary, size: 10, bold: true }, margin, 62);
    print({ text: 'Confira o envio, a variação e a quantidade antes de marcar cada item.', size: 9, color: muted }, margin, 77);

    band(top - 25, 25, '#E2E2E2');
    const heading = { size: 9, bold: true };
    print({ ...heading, text: 'CLIENTE E IDENTIFICAÇÃO' }, margin + inset, top - 9);
    print({ ...heading, text: 'QTD.' }, qtyX, top - 9, 'center');
    print({ ...heading, text: 'PRODUTO / VARIAÇÃO' }, productX + inset, top - 9);

    let y = top;
    for (const section of page) {
      band(y, section.height * leading, section.background);
      section.client.forEach((line, i) => print(line, margin + inset, y + 18 + i * leading, 'left', clientWidth - inset * 2));
      let rowY = y;
      for (const row of section.rows) {
        if (rowY > y) band(rowY, 0.5, rule, margin + clientWidth);
        if (row.quantity !== undefined) {
          print({ text: String(row.quantity), size: 15, bold: true }, qtyX, rowY + 22, 'center', qtyWidth - 6);
          ctx.strokeRect(qtyX - 6, rowY + 29, 12, 12);
        }
        row.lines.forEach((line, i) => print(line, productX + inset, rowY + 18 + i * leading, 'left', productWidth - inset * 2));
        rowY += row.height * leading;
      }
      y += section.height * leading;
      band(y - 0.6, 0.6, rule);
    }
    band(796, 0.6, rule);
    print({ text: 'Antes de embalar, confira todos os itens e quantidades.', size: 8.5, color: muted }, margin, 813);
    if (format === 'pdf') return pickingPdf(ctx.getImageData(0, 0, canvas.width, canvas.height));
    const png = canvas.toDataURL('image/png');
    if (!png.startsWith('data:image/png;base64,')) throw new Error('Falha ao gerar PNG da lista de separação.');
    return png.slice(png.indexOf(',') + 1);
  });
  return { pages: images, positions };
}
