import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import CatalogPage from './CatalogPage';

const api = vi.hoisted(() => ({ rpc: vi.fn(), role: 'manager', requests: [] as { table: string; from: number; to: number }[] }));
vi.mock('../../lib/supabase', () => ({
  supabase: { rpc: api.rpc, from(table: string) {
    const data: Record<string, unknown[]> = {
      organizations: [{ id: 'org', name: 'Loja' }],
      products: [{ id: 'p', name: 'Caneca' }, { id: 'p2', name: 'Manta Casal' }],
      organization_members: [{ business_role: api.role }],
      catalog_items: [{ product_id: 'p', variation_id: 'v', sku: 'AZ', produto: 'Caneca', ean: '00123',
        marca: 'Antiga', descricao: 'Azul', atributos: { cor: 'azul' }, imagens: [], componentes: [] },
        { product_id: 'p2', variation_id: 'v2', sku: 'ALCA', produto: 'Alça', ean: null,
          marca: '', descricao: '', atributos: {}, imagens: [], componentes: [] }],
    };
    const query = { select: () => query, eq: () => query, order: () => query,
      or: () => query,
      range: (start: number, end: number) => {
        api.requests.push({ table, from: start, to: end });
        return Promise.resolve({ data: start ? [] : data[table], error: null });
      } };
    return query;
  } },
}));
afterEach(() => { cleanup(); api.rpc.mockReset(); api.role = 'manager'; api.requests.length = 0; });

it('permite pesquisar o produto pelo nome ao adicionar uma variação', async () => {
  api.rpc.mockResolvedValue({ data: 'nova-variacao', error: null });
  render(<CatalogPage />);
  const product = await screen.findByRole<HTMLInputElement>('combobox', { name: 'Produto' });
  const options = document.getElementById(product.getAttribute('list')!);
  expect(options?.querySelector('option[value="Manta Casal"]')).toBeTruthy();

  await userEvent.type(product, 'Manta Casal');
  await userEvent.type(screen.getByLabelText('SKU'), 'MANTA-CASAL');
  await userEvent.click(screen.getByRole('button', { name: 'Cadastrar SKU' }));

  expect(api.rpc).toHaveBeenCalledWith('save_catalog_item', {
    org_id: 'org', item: { product_id: 'p2', sku: 'MANTA-CASAL' },
  });
});

it('edita produto e variação mantendo os identificadores', async () => {
  api.rpc.mockResolvedValue({ data: 'v', error: null });
  render(<CatalogPage />);
  await userEvent.click(await screen.findByRole('button', { name: 'Editar AZ' }));
  expect(screen.getByRole('group', { name: 'Informações básicas' })).toBeTruthy();
  expect(screen.getByRole('group', { name: 'Logística' })).toBeTruthy();
  expect(screen.getByRole('group', { name: 'Estoque e composição' })).toBeTruthy();
  expect(screen.getByLabelText<HTMLInputElement>('EAN').value).toBe('00123');
  for (const [label, value] of Object.entries({ Marca: 'Nova', Descrição: 'Cerâmica', Categoria: 'Casa',
    Fornecedor: 'Oficina', 'Peso (g)': '350', 'Altura (mm)': '90' })) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  await userEvent.selectOptions(screen.getByLabelText('Situação'), 'archived');
  fireEvent.change(screen.getByLabelText('Nome do atributo 1'), { target: { value: 'acabamento' } });
  fireEvent.change(screen.getByLabelText('Valor do atributo 1'), { target: { value: 'fosco' } });
  await userEvent.click(screen.getByRole('button', { name: 'Adicionar componente' }));
  await userEvent.selectOptions(screen.getByLabelText('SKU do componente 1'), 'ALCA');
  fireEvent.change(screen.getByLabelText('Quantidade do componente 1'), { target: { value: '2' } });
  await userEvent.click(screen.getByRole('button', { name: 'Salvar produto' }));
  expect(api.rpc).toHaveBeenCalledWith('save_catalog_item', { org_id: 'org', item: expect.objectContaining({
    product_id: 'p', variation_id: 'v', sku: 'AZ', marca: 'Nova', descricao: 'Cerâmica',
    categoria: 'Casa', fornecedor: 'Oficina', peso_g: 350, altura_mm: 90, situacao: 'archived',
    atributos: { acabamento: 'fosco' }, componentes: [{ sku: 'ALCA', quantity: 2 }],
  }) });
});

it('bloqueia salvar e cancelar enquanto o produto está sendo persistido', async () => {
  let finish!: (value:{data:string;error:null})=>void;
  api.rpc.mockReturnValue(new Promise(resolve => { finish = resolve; }));
  render(<CatalogPage />);
  await userEvent.click(await screen.findByRole('button', { name: 'Editar AZ' }));
  await userEvent.click(screen.getByRole('button', { name: 'Salvar produto' }));
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Salvar produto' }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Cancelar' }).disabled).toBe(true);
  finish({ data:'v', error:null });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Salvar produto' })).toBeNull());
});

it('exibe erros da prévia e impede confirmação com linhas inválidas', async () => {
  api.rpc.mockResolvedValue({ data: { affected: 1, errors: [{ line: 3, message: 'SKU obrigatório' }] }, error: null });
  render(<CatalogPage />);
  await userEvent.upload(await screen.findByLabelText('Planilha do catálogo'),
    new File(['produto;sku\nCaneca;AZ\nCaneca;'], 'catalogo.csv', { type: 'text/csv' }));
  expect((await screen.findByText(/Linha 3.*SKU obrigatório/)).textContent).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Confirmar importação' }).disabled).toBe(true);
  expect(api.rpc).toHaveBeenCalledTimes(1);
});

it('confirma apenas a prévia exibida e oferece exportação nos dois formatos', async () => {
  api.rpc.mockResolvedValueOnce({ data: { affected: 1, errors: [] }, error: null })
    .mockResolvedValue({ data: { affected: 1 }, error: null });
  render(<CatalogPage />);
  await userEvent.upload(await screen.findByLabelText('Planilha do catálogo'), new File(['produto;sku\nCaneca;AZ'], 'a.csv'));
  await screen.findByText(/1 linha\(s\) afetada/);
  await userEvent.click(screen.getByRole('button', { name: 'Confirmar importação' }));
  const preview = api.rpc.mock.calls[0][1];
  expect(api.rpc).toHaveBeenCalledWith('apply_catalog_import', { org_id: 'org', idempotency_key: preview.idempotency_key });
  for (const ext of ['CSV','XLSX']) expect(screen.getByRole('button', { name: 'Exportar ' + ext })).toBeTruthy();
});

it.each(['csv','xlsx'] as const)('preserva EAN e texto com separador em %s', async format => {
  const spreadsheetModule = "../../lib/spreadsheet";
  const { encodeSpreadsheet, readSpreadsheet } = await import(spreadsheetModule);
  const rows = [{ sku: '0012', produto: 'Caneca; azul', ean: '000789' }];
  const blob = await encodeSpreadsheet(format, Object.keys(rows[0]), rows);
  expect(await readSpreadsheet(new File([blob], 'catalogo.' + format))).toEqual({ rows, errors: [] });
});

it('rejeita SKU e EAN numéricos em XLSX com a linha física', async () => {
  const { default: write } = await import('write-excel-file/browser');
  const { readSpreadsheet } = await import('../../lib/spreadsheet');
  const blob = await write([
    [{ type: String, value: 'produto' }, { type: String, value: 'sku' }, { type: String, value: 'ean' }],
    [{ type: String, value: 'Caneca' }, { type: Number, value: 123 }, { type: Number, value: 789 }],
  ], { sheet: 'Catálogo' }).toBlob();
  expect(await readSpreadsheet(new File([blob], 'catalogo.xlsx'))).toEqual({
    rows: [], errors: [{ line: 2, message: 'SKU e EAN devem ser células de texto para preservar zeros à esquerda.' }],
  });
});

it('limita a listagem e usa uma leitura separada para exportar tudo', async () => {
  vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:test'), revokeObjectURL: vi.fn() });
  render(<CatalogPage />);
  await screen.findByRole('button', { name: 'Exportar CSV' });
  await waitFor(() => expect(api.requests.filter(request => request.table === 'catalog_items')).toEqual([
    { table: 'catalog_items', from: 0, to: 49 },
  ]));
  await userEvent.click(screen.getByRole('button', { name: 'Exportar CSV' }));
  expect(api.requests.filter(request => request.table === 'catalog_items').length).toBeGreaterThan(1);
  vi.unstubAllGlobals();
});

it('visualizador consulta sem edição nem importação', async () => {
  api.role = 'viewer';
  render(<CatalogPage />);
  await screen.findByRole('button', { name: 'Exportar CSV' });
  expect(screen.queryByRole('button', { name: 'Editar AZ' })).toBeNull();
  expect(screen.queryByLabelText('Planilha do catálogo')).toBeNull();
});
