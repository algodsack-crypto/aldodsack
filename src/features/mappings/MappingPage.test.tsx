import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import '../../styles.css';
import InventoryPage from '../inventory/InventoryPage';
import MappingPage, { MappingSuggestionPanel, type MappingSuggestion } from './MappingPage';

const { rpc, insert, remove } = vi.hoisted(() => ({
  rpc: vi.fn(async (_name: string, _args?: Record<string, unknown>): Promise<{ data?: unknown; error: { code: string } | null }> => ({ error: null })),
  insert: vi.fn(async (_key: Record<string, string>): Promise<{ error: { code: string } | null }> => ({ error: { code: '23505' } })),
  remove: vi.fn(async (_key: Record<string, string>) => ({ data: [{ account_id: 'acct' }], error: null })),
}));
const variation = { organization_id: 'org', id: 'sku-id', sku: 'SKU-42', product: 'Caneca interna' };
const listing = {
  account_name: "Conta de teste",
  organization_id: 'org', account_id: 'acct', variation_id: 'sku-id',
  sku: 'SKU-42', available: 7, external_variation_id: 'V1',
};
const listings = [
  { ...listing, channel: 'ML', external_listing_id: 'ML-42', title: 'Caneca ML', price: 29.9, status: 'active' },
  { ...listing, channel: 'Shopee', external_listing_id: 'SH-42', title: 'Caneca Shopee', price: 39.9, status: 'paused' },
  { ...listing, channel: 'Shopee', external_listing_id: 'SH-43', title: 'Caneca avulsa', price: 49.9,
    status: 'active', variation_id: null, sku: null, available: null, external_variation_id: 'V2' },
];

const fixtures = {
  organization_members: ['org','second'].map(organization_id => ({organization_id,business_role:'manager'})),
  listing_stock: listings,
  variations: [variation],
  catalog_items: [{ organization_id:'org', variation_id:'sku-id', sku:'SKU-42', produto:'Caneca interna' }],
  warehouses: [{ organization_id: 'org', id: 'w1', name: 'Principal' }],
  organizations: [{ id: 'org', name: 'Loja' }],
  stock_balances: [{ organization_id: 'org', variation_id: 'sku-id', warehouse_id: 'w1',
    sellable_physical: 9, reserved: 2, available: 7 }],
  listing_mapping_suggestions: [{ id: 'suggestion-live', organization_id: 'org', external_listing_id: 'SH-43',
    external_variation_id: 'V2', suggested_variation_id: null, match_kind: 'conflict', confidence_bps: 10000,
    reason: 'SKU duplicado', status: 'conflict' }],
  mapping_conflicts: [{ organization_id: 'org', external_listing_id: 'SH-43', external_variation_id: 'V2',
    candidate_variation_ids: ['sku-id'], status: 'open' }],
};
type Table = keyof typeof fixtures;
let records: Record<Table, Record<string, unknown>[]>;
let apiPageLimit: number;

vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc,
    from: (table: Table) => ({
      select: () => {
        let data = records[table] ?? [];
        let from = 0;
        let to = apiPageLimit - 1;
        const builder = {
          order: () => builder,
          eq: (column: string, value: string) => {
            data = data.filter(row => row[column] === value);
            return builder;
          },
          range: (start: number, end: number) => {
            from = start;
            to = end;
            return builder;
          },
          then: (resolve: (result: { error: null; data: Record<string, unknown>[] }) => void) =>
            Promise.resolve({ error: null, data: data.slice(from, Math.min(to + 1, from + apiPageLimit)) }).then(resolve),
        };
        return builder;
      },
      insert,
      delete: () => ({ match: (key: Record<string, string>) => ({ select: () => remove(key) }) }),
    }),
  },
}));

beforeEach(() => {
  records = structuredClone(fixtures);
  apiPageLimit = 100;
});
afterEach(() => { cleanup(); vi.clearAllMocks(); });

it('compara sugestões, mostra conflitos e exige confirmação para resolver em lote', async () => {
  const suggestions: MappingSuggestion[] = [
    { id: 's1', external_listing_id: 'ML-1', external_title: 'Caneca azul', suggested_variation_id: 'v1',
      suggested_sku: 'CAN-AZ', match_kind: 'similarity', confidence_bps: 7400, reason: 'Título semelhante', status: 'suggested' },
    { id: 's2', external_listing_id: 'ML-2', external_title: 'Caneca', suggested_variation_id: null,
      suggested_sku: null, candidate_variation_ids: ['v1','v2'], match_kind: 'conflict', confidence_bps: 10000, reason: 'EAN duplicado', status: 'conflict' },
    { id: 's3', external_listing_id: 'ML-3', external_title: 'Copo', suggested_variation_id: null,
      suggested_sku: null, candidate_variation_ids: ['v2','v3'], match_kind: 'conflict', confidence_bps: 10000, reason: 'SKU duplicado', status: 'conflict' },
  ];
  const resolve = vi.fn(async () => ({ affected: 3 }));
  render(<MappingSuggestionPanel suggestions={suggestions} onResolve={resolve} />);
  const user = userEvent.setup();
  expect(screen.getByText('74%')).toBeTruthy();
  expect(screen.getByText('EAN duplicado')).toBeTruthy();
  await user.click(screen.getByLabelText('Selecionar sugestão ML-1'));
  await user.click(screen.getByLabelText('Selecionar sugestão ML-2'));
  await user.click(screen.getByLabelText('Selecionar sugestão ML-3'));
  await user.click(screen.getByRole('button', { name: 'Revisar 3 vínculos' }));
  await user.selectOptions(screen.getByLabelText('SKU escolhido para ML-2'), 'v1');
  await user.selectOptions(screen.getByLabelText('SKU escolhido para ML-3'), 'v3');
  expect(screen.getByText('3 vínculos serão resolvidos')).toBeTruthy();
  const button = screen.getByRole('button', { name: 'Confirmar vínculos' });
  expect((button as HTMLButtonElement).disabled).toBe(true);
  await user.click(screen.getByLabelText('Confirmo a resolução de 3 vínculos'));
  await user.click(button);
  expect(resolve).toHaveBeenCalledWith([
    { suggestion_id: 's1', chosen_variation_id: null },
    { suggestion_id: 's2', chosen_variation_id: 'v1' },
    { suggestion_id: 's3', chosen_variation_id: 'v3' },
  ]);
});

it('integra sugestões e conflitos carregados na página de vínculos', async () => {
  render(<MappingPage />);
  expect(await screen.findByText('Sugestões e conflitos')).toBeTruthy();
  expect(screen.getByText('SKU duplicado')).toBeTruthy();
});

it('mostra o mesmo estoque central e os dados próprios de cada anúncio', async () => {
  render(<MappingPage />);
  const ml = within(await screen.findByRole('row', { name: /ML-42/ }));
  const shopee = within(screen.getByRole('row', { name: /SH-42/ }));
  for (const row of [ml, shopee]) {
    expect(row.getByText('SKU-42')).toBeTruthy();
    expect(row.getByText('7')).toBeTruthy();
    expect(row.getByText('V1')).toBeTruthy();
  }
  expect(ml.getByText(/29,90/)).toBeTruthy();
  expect(ml.getByText('Ativo')).toBeTruthy();
  expect(shopee.getByText(/39,90/)).toBeTruthy();
  expect(shopee.getByText('Pausado')).toBeTruthy();
});

it('mantém a tabela de vínculos dentro da largura disponível', async () => {
  render(<MappingPage />);
  await screen.findByRole('row', { name: /ML-42/ });
  expect(screen.getByRole('region', { name: 'Anúncios vinculados' })).toBeTruthy();
  const table=screen.getByRole('table');
  expect(getComputedStyle(table).tableLayout).toBe('fixed');
  expect(getComputedStyle(table).width).toBe('100%');
});

it('filtra vínculos por anúncio, SKU, ID externo e variação externa', async () => {
  render(<MappingPage />);
  await screen.findByRole('row', { name: /ML-42/ });
  const search = screen.getByLabelText<HTMLInputElement>('Pesquisar vínculos');
  const user = userEvent.setup();

  await user.type(search, 'caneca interna');
  expect(screen.getByRole('row', { name: /ML-42/ })).toBeTruthy();
  expect(screen.getByRole('row', { name: /SH-42/ })).toBeTruthy();
  expect(screen.queryByRole('row', { name: /SH-43/ })).toBeNull();

  await user.clear(search);
  await user.type(search, 'caneca avulsa');
  expect(screen.getByRole('row', { name: /SH-43/ })).toBeTruthy();
  expect(screen.queryByRole('row', { name: /ML-42/ })).toBeNull();

  await user.clear(search);
  await user.type(search, 'SKU-42');
  expect(screen.getByRole('row', { name: /ML-42/ })).toBeTruthy();
  expect(screen.getByRole('row', { name: /SH-42/ })).toBeTruthy();
  expect(screen.queryByRole('row', { name: /SH-43/ })).toBeNull();

  await user.clear(search);
  await user.type(search, 'SH-43');
  expect(screen.getByRole('row', { name: /SH-43/ })).toBeTruthy();
  expect(screen.queryByRole('row', { name: /ML-42/ })).toBeNull();

  await user.clear(search);
  await user.type(search, 'V2');
  expect(screen.getByRole('row', { name: /SH-43/ })).toBeTruthy();
  expect(screen.queryByRole('row', { name: /SH-42/ })).toBeNull();
});

it('mostra anúncio sem vínculo e informa conflito ao tentar vinculá-lo', async () => {
  rpc.mockResolvedValueOnce({ error: { code: '23505' } });
  render(<MappingPage />);
  const row = within(await screen.findByRole('row', { name: /SH-43/ }));
  expect(row.getByText('Sem vínculo')).toBeTruthy();
  await userEvent.type(row.getByRole('combobox'), 'Caneca interna · SKU-42');
  await userEvent.click(row.getByRole('button', { name: 'Vincular' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('já está vinculada');
});

it('exige motivo no ajuste e envia o motivo ao comando auditável', async () => {
  render(<InventoryPage userId="actor" />);
  expect(await screen.findByRole('row', { name: /SKU-42.*Principal.*9.*2.*7/ })).toBeTruthy();
  await userEvent.type(screen.getByLabelText('SKU'), 'SKU-42');
  await userEvent.selectOptions(screen.getByLabelText('Depósito'), 'w1');
  await userEvent.type(screen.getByLabelText('Quantidade'), '2');
  const reason = screen.getByLabelText('Motivo');
  await userEvent.type(reason, '   ');
  await userEvent.click(screen.getByRole('button', { name: 'Registrar ajuste' }));
  expect(rpc).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('Informe o motivo');
  await userEvent.clear(reason);
  await userEvent.type(reason, 'Contagem');
  await userEvent.click(screen.getByRole('button', { name: 'Registrar ajuste' }));
  expect(await screen.findByText('Ajuste registrado.')).toBeTruthy();
  expect(rpc).toHaveBeenCalledWith('apply_inventory_command', expect.objectContaining({
    reason: 'Contagem', quantity: 2, actor_id: 'actor', org_id: 'org',
  }));
});

it('recarrega a disponibilidade central depois de vincular um anúncio', async () => {
  rpc.mockImplementationOnce(async (name, key) => {
    expect(name).toBe('set_listing_mapping');
    expect(key).toEqual(expect.objectContaining({ org_id: 'org', provider: 'Shopee', marketplace_account_id: 'acct',
      listing_id: 'SH-43', external_variation: 'V2', internal_variation: 'sku-id' }));
    Object.assign(records.listing_stock[2], { variation_id: 'sku-id', sku: 'SKU-42', available: 7 });
    return { error: null };
  });

  render(<MappingPage />);
  const row = within(await screen.findByRole('row', { name: /SH-43/ }));
  await userEvent.type(row.getByRole('combobox'), 'Caneca interna · SKU-42');
  await userEvent.click(row.getByRole('button', { name: 'Vincular' }));
  const refreshed = within(await screen.findByRole('row', { name: /SH-43.*SKU-42.*7/ }));
  expect(refreshed.queryByText('Sem vínculo')).toBeNull();
});

it('desvincula somente a variação externa selecionada e recarrega o saldo', async () => {
  rpc.mockImplementationOnce(async (name, key) => {
    expect(name).toBe('set_listing_mapping');
    expect(key).toEqual(expect.objectContaining({ org_id: 'org', provider: 'ML', marketplace_account_id: 'acct',
      listing_id: 'ML-42', external_variation: 'V1', internal_variation: null }));
    Object.assign(records.listing_stock[0], { variation_id: null, sku: null, available: null });
    return { data: [{ account_id: 'acct' }], error: null };
  });

  render(<MappingPage />);
  const row = within(await screen.findByRole('row', { name: /ML-42/ }));
  await userEvent.click(row.getByRole('button', { name: 'Desvincular' }));
  expect(await screen.findByRole('row', { name: /ML-42.*Sem vínculo/ })).toBeTruthy();
  expect(screen.getByRole('row', { name: /SH-42.*SKU-42.*7/ })).toBeTruthy();
});

function seedBeyondPage() {
  apiPageLimit = 50;
  for (let index = 0; index < 100; index++) {
    records.organizations.push({ id: `extra-${index}`, name: `Loja ${index}` });
  }
  records.organizations.push({ id: 'second', name: 'Segunda loja' });
  for (let index = 0; index <= 100; index++) {
    const suffix = String(index).padStart(3, '0');
    const warehouse = { organization_id: 'second', id: `w-${suffix}`, name: `Depósito ${suffix}` };
    const sku = { organization_id: 'second', id: `sku-${suffix}`, sku: `SKU-${suffix}` };
    records.warehouses.push(warehouse);
    records.variations.push(sku);
    records.catalog_items.push({ organization_id:'second', variation_id:sku.id, sku:sku.sku, produto:`Produto ${suffix}` });
    records.stock_balances.push({
      ...fixtures.stock_balances[0], organization_id: 'second', variation_id: sku.id, warehouse_id: warehouse.id,
    });
    records.listing_stock.push({
      ...listings[index === 100 ? 2 : 0], organization_id: 'second', external_listing_id: `SH-extra-${suffix}`,
    });
  }
}

it('acessa anúncios e SKUs além da primeira página em outra organização', async () => {
  seedBeyondPage();
  render(<MappingPage />);
  await userEvent.selectOptions(await screen.findByLabelText('Organização'), 'second');
  const row = within(await screen.findByRole('row', { name: /SH-extra-100/ }));
  const input=row.getByRole<HTMLInputElement>('combobox');
  const options=document.getElementById(input.getAttribute('list')!);
  expect(options?.querySelector('option[value="Produto 100 · SKU-100"]')).toBeTruthy();
  expect(options?.querySelector('option[value="Caneca interna · SKU-42"]')).toBeNull();
  expect(screen.queryByRole('row', { name: /ML-42/ })).toBeNull();
});

it('acessa saldos, SKUs e depósitos além da primeira página em outra organização', async () => {
  seedBeyondPage();
  render(<InventoryPage userId="actor" />);
  await userEvent.selectOptions(await screen.findByLabelText('Organização'), 'second');
  expect(await screen.findByRole('row', { name: /SKU-000.*Depósito 000/ })).toBeTruthy();
  expect(screen.queryByRole('row', { name: /SKU-100.*Depósito 100/ })).toBeNull();
  expect(screen.queryByRole('row', { name: /SKU-42/ })).toBeNull();
});

it('mantém a organização e o ajuste enquanto o RPC está pendente', async () => {
  records.organizations.push({ id: 'second', name: 'Segunda loja' });
  let failRequest!: (reason: Error) => void;
  rpc.mockReturnValueOnce(new Promise((_resolve, reject) => { failRequest = reject; }));

  render(<InventoryPage userId="actor" />);
  await screen.findByRole('row', { name: /SKU-42.*Principal/ });
  const user = userEvent.setup();
  const organization = screen.getByLabelText<HTMLSelectElement>('Organização');
  const reason = screen.getByLabelText<HTMLInputElement>('Motivo');
  await user.type(screen.getByLabelText('SKU'), 'SKU-42');
  await user.selectOptions(screen.getByLabelText('Depósito'), 'w1');
  await user.type(screen.getByLabelText('Quantidade'), '2');
  await user.type(reason, 'Contagem');
  await user.click(screen.getByRole('button', { name: 'Registrar ajuste' }));

  expect(rpc).toHaveBeenCalledTimes(1);
  await user.selectOptions(organization, 'second');
  expect(organization.value).toBe('org');
  expect(organization.disabled).toBe(true);
  expect(screen.getByLabelText('Motivo')).toBe(reason);
  expect(reason.value).toBe('Contagem');

  failRequest(new Error('Resposta indisponível'));
  await screen.findByRole('alert');
  expect(organization.disabled).toBe(false);
  await user.click(screen.getByRole('button', { name: 'Registrar ajuste' }));
  await screen.findByText('Ajuste registrado.');
  expect(rpc).toHaveBeenCalledTimes(2);
  expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[0]);
  await user.selectOptions(organization, 'second');
  expect(organization.value).toBe('second');
  expect(await screen.findByText('Nenhum saldo registrado.')).toBeTruthy();
});


it.each(['before', 'after'])('acknowledges a successful adjustment when returning %s the RPC response', async timing => {
  let finishRequest!: (response: { error: null }) => void;
  rpc.mockReturnValueOnce(new Promise(resolve => { finishRequest = resolve; }));

  const user = userEvent.setup();
  const userId = `navigation-${timing}`;
  const inventory = render(<InventoryPage userId={userId} />);
  await screen.findByRole('row', { name: /SKU-42.*Principal/ });
  await user.type(screen.getByLabelText('SKU'), 'SKU-42');
  await user.selectOptions(screen.getByLabelText('Depósito'), 'w1');
  await user.type(screen.getByLabelText('Quantidade'), '2');
  await user.type(screen.getByLabelText('Motivo'), 'Contagem');
  await user.click(screen.getByRole('button', { name: 'Registrar ajuste' }));
  expect(rpc).toHaveBeenCalledTimes(1);
  inventory.unmount();

  const otherAccount = render(<InventoryPage userId="another-account" />);
  await screen.findByRole('row', { name: /SKU-42.*Principal/ });
  expect(screen.getByLabelText<HTMLInputElement>('Motivo').value).toBe('');

  async function finishAdjustment() {
    await act(async () => {
      records.stock_balances[0].sellable_physical = 11;
      records.stock_balances[0].available = 9;
      finishRequest({ error: null });
    });
  }

  if (timing === 'after') await finishAdjustment();
  expect(screen.queryByText('Ajuste registrado.')).toBeNull();
  otherAccount.unmount();

  const returned = render(<InventoryPage userId={userId} />);
  if (timing === 'before') {
    await screen.findByRole('button', { name: 'Registrar ajuste' });
    expect(screen.getByRole<HTMLFieldSetElement>('group', { name: 'Dados do ajuste' }).disabled).toBe(true);
    await finishAdjustment();
  }
  await screen.findByText('Ajuste registrado.');
  await screen.findByRole('row', { name: /SKU-42.*Principal.*11.*2.*9/ });
  expect(screen.getByLabelText<HTMLInputElement>('Quantidade').value).toBe('');
  expect(screen.getByLabelText<HTMLInputElement>('Motivo').value).toBe('');
  await user.click(screen.getByRole('button', { name: 'Registrar ajuste' }));
  expect(rpc).toHaveBeenCalledTimes(1);

  returned.unmount();
  render(<InventoryPage userId={userId} />);
  await screen.findByRole('row', { name: /SKU-42.*Principal.*11.*2.*9/ });
  expect(screen.queryByText('Ajuste registrado.')).toBeNull();
});
