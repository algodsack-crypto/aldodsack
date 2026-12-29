import { requireBoxes, titles, type Job, type Plan, type SheetKind } from './printManifest';

type Sheet = { heading:string; detail:string; rows:{lines:string[]; count:string; check:boolean}[] };
type Row = Plan['products'][number];

export function sheetJob(plan: Plan, kind: SheetKind): Job {
  if (kind === 'check') requireBoxes(plan);
  const canvas = document.createElement('canvas');
  canvas.width = 1240;
  canvas.height = 1754;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw Error('Não foi possível preparar as folhas A4.');
  const pages: Sheet[] = [];
  const font = '25px Arial, sans-serif';
  ctx.font = font;
  function wrap(text:string) {
    const result:string[] = [];
    let line = '';
    for (const word of text.trim().split(/\s+/)) {
      if (line && ctx!.measureText(line + ' ' + word).width <= 905) { line += ' ' + word; continue; }
      if (line) result.push(line);
      line = '';
      for (const char of word) {
        if (ctx!.measureText(line + char).width > 905) { result.push(line); line = ''; }
        line += char;
      }
    }
    if (line) result.push(line);
    return result;
  }
  let used = 0;
  let page: Sheet;
  function begin(heading:string, detail:string) {
    page = {heading, detail, rows:[]};
    pages.push(page);
    used = 0;
  }
  function add(text:string[], count:string, check = false) {
    const lines = text.flatMap(wrap);
    if (lines.length > 38) throw Error('Descrição longa demais para uma folha. Revise os dados.');
    const height = Math.max(lines.length, 2) + 1;
    if (used + height > 39) begin(page.heading, page.detail);
    page.rows.push({lines, count, check});
    used += height;
  }
  function product({product:p, qty, checked, received}: Row) {
    add([
      [p.title,p.variation].filter(Boolean).join(' · '),
      [p.sku && 'SKU ' + p.sku, p.mlb, p.variant && 'Variação ' + p.variant].filter(Boolean).join(' · '),
      [p.inventory && 'Inventário ' + p.inventory, p.barcode && 'Código ' + p.barcode,
        p.restricted && 'Restrito'].filter(Boolean).join(' · '),
      kind === 'check' ? 'Conferido ' + checked + ' / ' + qty + '     Recebido ' + received + '     Contagem ______________' : '',
    ], String(qty), true);
  }
  const totals = plan.products.length + ' produto(s)   ·   ' + plan.units + ' unidade(s)   ·   ' + plan.volumes.length + ' caixa(s)';
  const measures = (box:Plan['volumes'][number]) =>
    [box.weight ? box.weight + ' kg' : 'Peso pendente', [box.length,box.width,box.height].every(Boolean)
      ? [box.length,box.width,box.height].join(' × ') + ' cm' : 'Medidas pendentes'].join('   ·   ');
  if (kind === 'picking') {
    begin(totals, 'Separe na ordem abaixo e marque cada produto.');
    plan.products.forEach(product);
  } else if (kind === 'summary') {
    const checked = plan.products.reduce((sum,row) => sum + row.checked, 0);
    const received = plan.products.reduce((sum,row) => sum + row.received, 0);
    begin(totals, 'Conferidas ' + checked + '   ·   Recebidas ' + received + '   ·   Sem caixa ' + plan.unassigned);
    for (const box of plan.volumes) {
      add(['Caixa ' + box.code + '   ·   ' + box.rows.length + ' produto(s)', measures(box),
        'Conferidas ' + box.rows.reduce((n,r) => n + r.checked,0) + '   ·   Recebidas ' + box.rows.reduce((n,r) => n + r.received,0)],
        String(box.rows.reduce((n,r) => n + r.qty,0)));
    }
    if (plan.unassigned) add(['Unidades sem caixa'], String(plan.unassigned));
  } else {
    for (const box of plan.volumes) {
      begin('Caixa ' + box.code, measures(box) + '   ·   ' + box.rows.reduce((n,r) => n + r.qty,0) + ' unidade(s)');
      box.rows.forEach(product);
    }
  }

  // Rasterize on demand. The spooler and the viewer use the same PNG renderer.
  function render(index:number) {
    const sheet = pages[index];
    const c = ctx!;
    c.fillStyle = 'white';
    c.fillRect(0,0,1240,1754);
    c.fillStyle = '#203239';
    c.font = 'bold 38px Arial, sans-serif';
    c.fillText('FULL   /   ' + titles[kind], 64, 100, 1112);
    c.font = font;
    c.fillText('Remessa ' + plan.id + (plan.reference ? '   ·   Ref. ' + plan.reference : ''),64,146,1112);
    c.fillText([plan.center,plan.appointment].filter(Boolean).join('   ·   '),64,182,1112);
    c.font = 'bold 30px Arial, sans-serif';
    c.fillText(sheet.heading,64,240,1112);
    c.font = font;
    c.fillText(sheet.detail,64,280,1112);
    c.fillStyle = '#28545a';
    c.fillRect(64,310,1112,50);
    c.fillStyle = 'white';
    c.fillText(kind === 'summary' ? 'Volumes' : 'Produtos',84,344);
    c.fillText('Unidades',1035,344);
    let y = 360;
    sheet.rows.forEach(({lines,count,check},i) => {
      const height = (Math.max(lines.length,2)+1)*32;
      c.fillStyle = i%2 ? '#fff' : '#f1f5f5';
      c.fillRect(64,y,1112,height);
      c.fillStyle = '#203239';
      c.font = font;
      lines.forEach((line,j) => c.fillText(line,84,y+36+j*32,905));
      c.font = 'bold 30px Arial, sans-serif';
      c.textAlign = 'center';
      c.fillText(count,1090,y+37,136);
      c.textAlign = 'left';
      c.lineWidth = 2;
      if (check) c.strokeRect(1077,y+52,26,26);
      y += height;
    });
    c.font = font;
    c.fillText('Conferente ___________________________________',64,1670);
    c.fillText('Página ' + (index+1) + ' de ' + pages.length,915,1670,265);
    const png = canvas.toDataURL('image/png');
    if (!png.startsWith('data:image/png;base64,')) throw Error('Falha ao renderizar a folha A4.');
    return png.slice(png.indexOf(',')+1);
  }
  return {kind,total:pages.length,name:i => pages[i].heading,page:render,image:render};
}
