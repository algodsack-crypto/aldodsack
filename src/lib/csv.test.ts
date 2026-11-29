import { expect, it } from 'vitest';
import { parseCsv, toCsv } from './csv';

it('gera CSV brasileiro com BOM, aspas e colunas explícitas', () => {
  const csv=toCsv(['pedido','observacao'],[{pedido:'ML-1',observacao:'linha 1; "urgente"'}]);
  expect(csv).toBe('\uFEFFpedido;observacao\r\nML-1;"linha 1; ""urgente"""\r\n');
});

it('lê CSV com separador brasileiro, aspas e cabeçalhos normalizados', () => {
  expect(parseCsv('Produto;SKU\r\n"Caneca; azul";CAN-01\r\n')).toEqual([
    { produto:'Caneca; azul',sku:'CAN-01' },
  ]);
});

it('rejeita aspas abertas, cabeçalhos duplicados e colunas ausentes', () => {
  expect(()=>parseCsv('produto;sku\n"aberto;A')).toThrow();
  expect(()=>parseCsv('produto;Produto\nA;B')).toThrow();
  expect(()=>parseCsv('produto;sku\nA')).toThrow();
});

it('neutraliza fórmulas ao exportar para planilhas', () => {
  const csv=toCsv(['sku'],[{sku:'=HYPERLINK("x")'},{sku:'+1+1'},{sku:'normal'}]);
  expect(csv).toContain("'=HYPERLINK");
  expect(csv).toContain("'+1+1");
  expect(csv).toContain('\r\nnormal\r\n');
});
