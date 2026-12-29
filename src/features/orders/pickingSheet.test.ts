import { unzlibSync } from 'fflate';
import { afterEach, expect, it, vi } from 'vitest';
import { pickingOutput, pickingSheets, type PickingBlock } from './pickingSheet';

const item = { title: 'Kit c/ 4 peças 20x30cm', quantity: 4, sku: 'REF-c/1', variation: ['Cor: Açafrão', 'Desenho: Sol'] };
const block: PickingBlock = {
  number: 1, buyer: 'João Sá', shipment: 'S-1', pack: 'P-1', orders: ['ML-01', 'ML-02'], items: [item],
};

afterEach(() => vi.restoreAllMocks());

type CanvasLine = { text: string; x: number; y: number; font: string; align: string };

function recordCanvas() {
  const pages: CanvasLine[][] = [];
  const colors = new Set<string>();
  let lines: CanvasLine[] = [];
  const ctx = {
    font: '', textAlign: '', scale: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(),
    set fillStyle(color: string) { colors.add(color); },
    set strokeStyle(color: string) { colors.add(color); },
    measureText(text: string) {
      return { width: Array.from(text).length * Number.parseFloat(this.font.split('px')[0].split(' ').pop()!) * 0.55 };
    },
    fillText(text: string, x: number, y: number) {
      lines.push({ text, x, y, font: this.font, align: this.textAlign });
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockImplementation(function (this: HTMLCanvasElement, type) {
    expect([this.width, this.height, type]).toEqual([1240, 1754, 'image/png']);
    pages.push(lines);
    lines = [];
    return 'data:image/png;base64,' + btoa('png' + pages.length);
  });
  return { pages, ctx, colors };
}

function expectPageNumber(page: CanvasLine[], number: number) {
  const market = page.find(line => line.text === 'Mercado Livre')!;
  expect(market.x).toBeGreaterThan(450);
  expect(market.y).toBeLessThan(55);
  const beside = page.filter(line => line.x > market.x && Math.abs(line.y - market.y) <= 5);
  expect(beside.map(line => line.text)).toEqual([String(number)]);
  expect(beside[0].align).toBe('right');
  expect(beside[0].font).toMatch(/^bold 22(?:px|pt)\b/);
  expect(beside[0].x).toBeGreaterThan(530);
  const margins = page.filter(line => line.y < 108 || line.y > 795);
  expect(margins.map(line => line.text).join(' ')).not.toMatch(/Página|\d+\s*(?:de|\/)\s*\d+/i);
}

it('não imprime uma página vazia', () => {
  expect(pickingSheets([])).toEqual([]);
  expect(pickingOutput([])).toEqual({ pages: [], positions: [] });
});

it('gera PNG em base64 puro, mantém a ordem recebida e soma pedidos, linhas e unidades do lote', () => {
  const { pages, ctx } = recordCanvas();
  const first = { ...block, number: 22, buyer: 'Ana', shipment: 'S-2', pack: null, orders: ['ML-03'],
    items: [{ title: 'Café', quantity: 1, variation: [], sku: '' }] };
  expect(pickingSheets([first, block])).toEqual([btoa('png1')]);
  expect(ctx.scale).toHaveBeenCalledWith(150 / 72, 150 / 72);
  const texts = pages[0].map(line => line.text);
  expect(texts).toContain('3 pedidos · 2 linhas de produtos · 5 unidades de venda');
  expect(texts.filter(text => /^(0|Envio:|Pack ID:|ML-|Café|Kit|Cor:|Desenho:|SKU:)/.test(text))).toEqual([
    '022. Ana', 'Envio: S-2', 'ML-03', 'Café', '001. João Sá', 'Envio: S-1', 'Pack ID: P-1',
    'ML-01', 'ML-02', 'Kit com 4 peças 20 x 30 cm', 'Cor: Açafrão', 'Desenho: Sol', 'SKU: REF-c/1',
  ]);
  const find = (text: string) => pages[0].find(line => line.text === text)!;
  expect(find('Mercado Livre').align).toBe('right');
  expect(find('CLIENTE E IDENTIFICAÇÃO').x).toBeLessThan(find('QTD.').x);
  expect(find('QTD.').x).toBeLessThan(find('PRODUTO / VARIAÇÃO').x);
  const qty = pages[0].find(line => line.text === '4' && line.align === 'center')!;
  expect(qty.x).toBe(find('QTD.').x);
  expect(qty.font).toMatch(/bold 15px Arial/);
  expect(ctx.strokeRect).toHaveBeenCalledTimes(2);
  const [x, y, width, height] = ctx.strokeRect.mock.calls[1];
  expect(x + width / 2).toBe(qty.x);
  expect(y).toBeGreaterThan(qty.y);
  expect(width).toBe(height);
});

it('usa somente cores neutras no texto, nos fundos e nos contornos', () => {
  const { colors } = recordCanvas();
  pickingSheets([block, { ...block, number: 2, items: [item, item] }]);
  expect(colors.size).toBeGreaterThan(1);
  for (const color of colors) expect(color).toMatch(/^#([\da-f]{1,2})\1\1$/i);
});

it('leva o bloco inteiro para a próxima folha se couber nela', () => {
  const { pages } = recordCanvas();
  const items = Array.from({ length: 8 }, (_, i) => ({ ...item, title: 'Produto ' + i }));
  pickingSheets([{ ...block, items }, { ...block, number: 2, buyer: 'Bia', items }]);
  expect(pages).toHaveLength(2);
  pages.forEach((page, index) => {
    const texts = page.map(line => line.text);
    expectPageNumber(page, index + 1);
    expect(texts).toContain('4 pedidos · 16 linhas de produtos · 64 unidades de venda');
    expect(texts.filter(text => text.startsWith('Produto '))).toEqual(items.map(i => i.title));
    expect(texts.filter(text => /^00/.test(text))).toEqual([index ? '002. Bia' : '001. João Sá']);
  });
});

it('repete a identificação sem duplicar itens quando um envio ocupa várias páginas', () => {
  const { pages, ctx } = recordCanvas();
  const items = Array.from({ length: 35 }, (_, i) => ({ ...item, title: 'Linha ' + i }));
  const images = pickingSheets([{ ...block, items }]);
  expect(images.length).toBeGreaterThan(2);
  expect(images).toEqual(pages.map((_, i) => btoa('png' + (i + 1))));
  for (const page of pages.slice(1)) {
    const texts = page.map(line => line.text);
    expect(texts).toEqual(expect.arrayContaining(['001. João Sá', 'Envio: S-1', 'Pack ID: P-1', 'ML-01', 'ML-02']));
    expect(texts.join(' ')).toMatch(/continuação/i);
  }
  expect(pages.flat().map(line => line.text).filter(t => t.startsWith('Linha '))).toEqual(items.map(i => i.title));
  expect(ctx.strokeRect).toHaveBeenCalledTimes(items.length);
});

it('quebra até palavras enormes sem perder conteúdo, repetir a quantidade ou ocupar o rodapé', () => {
  const { pages, ctx } = recordCanvas();
  const title = 'ÁÇ🚀'.repeat(3200) + 'Fim';
  pickingSheets([{ ...block, items: [{ ...item, title }] }]);
  expect(pages.length).toBeGreaterThan(2);
  const all = pages.flat();
  const parts = all.filter(line => /^[ÁÇ🚀F]/u.test(line.text) && line.x > 280);
  expect(parts.map(line => line.text).join('')).toBe(title);
  for (const part of parts) {
    expect(part.y).toBeGreaterThan(108);
    expect(part.y).toBeLessThan(795);
    expect(part.x + Array.from(part.text).length * 10.5 * 0.55).toBeLessThan(566);
  }
  expect(all.filter(line => line.text === '4' && line.align === 'center')).toHaveLength(1);
  expect(ctx.strokeRect).toHaveBeenCalledTimes(1);
  expect(pages.at(-1)!.map(line => line.text)).toContain('SKU: REF-c/1');
});

it('aproveita a última linha e preserva os códigos que excedem uma folha', () => {
  const { pages } = recordCanvas();
  const orders = Array.from({ length: 50 }, (_, i) => 'ML-' + (100 + i));
  expect(pickingSheets([{ ...block, orders: orders.slice(0, 44) }])).toHaveLength(1);
  pages.length = 0;
  pickingSheets([{ ...block, orders }]);
  expect(pages).toHaveLength(2);
  expect(pages[1].map(line => line.text)).toEqual(expect.arrayContaining(['001. João Sá', 'Envio: S-1', 'Pack ID: P-1']));
  expect(pages.flat().map(line => line.text).filter(text => text.startsWith('ML-'))).toEqual(orders);
});

it('omite campos ausentes e ajusta o resumo para uma unidade', () => {
  const { pages } = recordCanvas();
  pickingSheets([{ ...block, pack: null, orders: ['ML-1'], items: [{ ...item, quantity: 1, sku: '', variation: [] }] }]);
  const texts = pages[0].map(line => line.text);
  expect(texts).toContain('1 pedido · 1 linha de produto · 1 unidade de venda');
  expect(texts.join(' ')).not.toMatch(/Pack ID|SKU:|Cor:/);
});

it('interrompe a geração se o navegador não conseguir exportar PNG', () => {
  recordCanvas();
  vi.mocked(HTMLCanvasElement.prototype.toDataURL).mockReturnValue('data:,');
  expect(() => pickingSheets([block])).toThrow(/PNG/);
});

it('mantém sequência, totais e paginação global além de 20 páginas', () => {
  const { pages, ctx } = recordCanvas();
  const blocks = Array.from({ length: 286 }, (_, i) => ({
    ...block, number: i + 1, shipment: 'S-' + i, pack: null, orders: ['ML-' + i],
  }));
  const images = pickingSheets(blocks);
  expect(images.length).toBeGreaterThan(20);
  const texts = pages.flat().map(line => line.text);
  expect(texts.filter(text => text.startsWith('Envio: '))).toEqual(blocks.map(b => 'Envio: ' + b.shipment));
  expect(texts.filter(text => text.startsWith('ML-'))).toEqual(blocks.flatMap(b => b.orders));
  expect(ctx.strokeRect).toHaveBeenCalledTimes(286);
  for (const [index, page] of pages.entries()) {
    expect(page.map(line => line.text)).toContain('286 pedidos · 286 linhas de produtos · 1144 unidades de venda');
    expectPageNumber(page, index + 1);
  }
});

it('numera 37 folhas de 1 a 37 ao lado de Mercado Livre, sem total nem reinício', () => {
  const { pages } = recordCanvas();
  const blocks = Array.from({ length: 37 }, (_, i) => ({ ...block, number: i + 1, items: Array(8).fill(item) }));
  expect(pickingOutput(blocks).pages).toHaveLength(37);
  expect(pages).toHaveLength(37);
  pages.forEach((page, index) => expectPageNumber(page, index + 1));
});

it.each([1, 33, 50, 51, 100, 133, 286])('mapeia as posições desenhadas por folha para %i envios', count => {
  const { pages } = recordCanvas();
  const blocks = Array.from({ length: count }, (_, i) => Object.freeze({
    ...block, number: i + 1, shipment: 'S-' + i, orders: ['ML-' + i],
    items: [{ ...item, variation: Array(i % 7).fill('Cor: Azul') }],
  }));
  Object.freeze(blocks);
  const output = pickingOutput(blocks);
  expect(output.pages).toEqual(pages.map((_, i) => btoa('png' + (i + 1))));
  expect(output.positions).toEqual(pages.map(page => page
    .filter(line => line.text.endsWith('. João Sá'))
    .map(line => Number.parseInt(line.text, 10))));
  expect(output.positions.flat()).toEqual(blocks.map(b => b.number));
  expect(pickingOutput(blocks).positions).toEqual(output.positions);
});

it('mantém as posições originais na reimpressão e move o envio misto inteiro para a próxima folha', () => {
  const { pages } = recordCanvas();
  const first = { ...block, number: 133, items: Array(8).fill(item) };
  const mixed = { ...block, number: 51, shipment: 'S-51', orders: ['ML-51', 'ML-52'],
    items: [{ ...item, sku: 'AZUL' }, { ...item, sku: 'VERDE' }] };
  expect(pickingOutput([first, mixed]).positions).toEqual([[133], [51]]);
  expect(pages[0].map(line => line.text)).toContain('133. João Sá');
  expect(pages[1].map(line => line.text).filter(text => /^(051\.|ML-|SKU:)/.test(text))).toEqual([
    '051. João Sá', 'ML-51', 'ML-52', 'SKU: AZUL', 'SKU: VERDE',
  ]);
});

it('bloqueia o lote antes de gerar imagens se uma posição não couber na folha', () => {
  const { pages } = recordCanvas();
  const large = { ...block, number: 51, shipment: 'S-51', items: Array(10).fill(item) };
  expect(() => pickingOutput([block, large])).toThrow(/posição 51.*folha/i);
  expect(pages).toHaveLength(0);
});

it('bloqueia posição duplicada antes de gerar imagens', () => {
  const { pages } = recordCanvas();
  expect(() => pickingOutput([block, block])).toThrow(/posição 1.*duplicada/i);
  expect(pages).toHaveLength(0);
});

it('gera PDF A4 com o mesmo agrupamento da conferência e posições válidas no índice',()=>{
  const {ctx}=recordCanvas();
  const pixels=vi.fn(()=>({width:1240,height:1754,data:new Uint8ClampedArray(1240*1754*4).fill(255)}));
  Object.assign(ctx,{getImageData:pixels});
  const layout=pickingOutput([block],'layout');
  expect(pixels).not.toHaveBeenCalled();
  const output=pickingOutput([block],'pdf');
  expect(output.positions).toEqual(layout.positions);
  expect(output.pages).toHaveLength(1);
  const pdf=atob(output.pages[0]);
  expect(pdf).toMatch(/^%PDF-1.4/);
  expect(pdf).toContain('/MediaBox [0 0 595.276 841.890]');
  const image = pdf.slice(pdf.indexOf('/Subtype /Image'));
  const dictionary = image.slice(0, image.indexOf('stream\n'));
  expect(dictionary).toContain('/Width 1240 /Height 1754');
  expect(dictionary).toContain('/ColorSpace /DeviceGray');
  expect(dictionary).toMatch(/\/BitsPerComponent 8\b/);
  const compressed = image.slice(dictionary.length + 'stream\n'.length, image.indexOf('\nendstream'));
  const samples = unzlibSync(Uint8Array.from(compressed, byte => byte.charCodeAt(0)));
  expect(samples.length).toBe(1240 * 1754);
  const xref=Number(/startxref\n(\d+)\n%%EOF/.exec(pdf)![1]);
  const index=pdf.slice(xref).split('\n');
  expect(index[0]).toBe('xref');
  for(let i=1;i<=5;i++)expect(pdf.slice(Number(index[i+2].slice(0,10)),Number(index[i+2].slice(0,10))+7)).toBe(i+' 0 obj');
});
