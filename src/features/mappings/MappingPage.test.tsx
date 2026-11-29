import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import InventoryPage from '../inventory/InventoryPage';
import MappingPage from './MappingPage';

const { rpc, insert, remove } = vi.hoisted(() => ({
  rpc: vi.fn(async () => ({ error: null })),
  insert: vi.fn(async (_key: Record<string, string>): Promise<{ error: { code: string } | null }> => ({ error: { code: '23505' } })),
  remove: vi.fn(async (_key: Record<string, string>) => ({ data: [{ account_id: 'acct' }], error: null })),
}));
const variation = { organization_id: 'org', id: 'sku-id', sku: 'SKU-42' };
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
  listing_stock: listings,
  variations: [variation],
  warehouses: [{ organization_id: 'org', id: 'w1', name: 'Principal' }],
  organizations: [{ id: 'org', name: 'Loja' }],
  stock_balances: [{ organization_id: 'org', variation_id: 'sku-id', warehouse_id: 'w1',
    sellable_physical: 9, reserved: 2, available: 7 }],
};
type Table = keyof typeof fixtures;
let records: Record<Table, Record<string, unknown>[]>;
let apiPageLimit: number;

vi.mock('../../lib/supabase', () => ({
  supabase: {
    rpc,
    from: (table: Table) => ({
      select: () => {
        let data = records[table];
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

it('mostra anúncio sem vínculo e informa conflito ao tentar vinculá-lo', async () => {
  render(<MappingPage />);
  const row = within(await screen.findByRole('row', { name: /SH-43/ }));
  expect(row.getByText('Sem vínculo')).toBeTruthy();
  await userEvent.selectOptions(row.getByRole('combobox'), 'sku-id');
  await userEvent.click(row.getByRole('button', { name: 'Vincular' }));
  await screen.findByRole('alert');
  expect(screen.getByRole('alert').textContent).toContain('já está vinculada');
});

it('exige motivo no ajuste e envia o motivo ao comando auditável', async () => {
  render(<InventoryPage userId="actor" />);
  expect(await screen.findByRole('row', { name: /SKU-42.*Principal.*9.*2.*7/ })).toBeTruthy();
  await userEvent.selectOptions(screen.getByLabelText('SKU'), 'sku-id');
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
  insert.mockImplementationOnce(async key => {
    expect(key).toEqual({
      organization_id: 'org', channel: 'Shopee', account_id: 'acct',
      external_listing_id: 'SH-43', external_variation_id: 'V2', variation_id: 'sku-id',
    });
    Object.assign(records.listing_stock[2], { variation_id: 'sku-id', sku: 'SKU-42', available: 7 });
    return { error: null };
  });

  render(<MappingPage />);
  const row = within(await screen.findByRole('row', { name: /SH-43/ }));
  await userEvent.selectOptions(row.getByRole('combobox'), 'sku-id');
  await userEvent.click(row.getByRole('button', { name: 'Vincular' }));
  const refreshed = within(await screen.findByRole('row', { name: /SH-43.*SKU-42.*7/ }));
  expect(refreshed.queryByText('Sem vínculo')).toBeNull();
});

it('desvincula somente a variação externa selecionada e recarrega o saldo', async () => {
  remove.mockImplementationOnce(async key => {
    expect(key).toEqual({
      organization_id: 'org', channel: 'ML', account_id: 'acct',
      external_listing_id: 'ML-42', external_variation_id: 'V1', variation_id: 'sku-id',
    });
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
  expect(within(row.getByRole('combobox')).getByRole('option', { name: 'SKU-100' })).toBeTruthy();
  expect(within(row.getByRole('combobox')).queryByRole('option', { name: 'SKU-42' })).toBeNull();
  expect(screen.queryByRole('row', { name: /ML-42/ })).toBeNull();
});

it('acessa saldos, SKUs e depósitos além da primeira página em outra organização', async () => {
  seedBeyondPage();
  render(<InventoryPage userId="actor" />);
  await userEvent.selectOptions(await screen.findByLabelText('Organização'), 'second');
  expect(await screen.findByRole('row', { name: /SKU-100.*Depósito 100/ })).toBeTruthy();
  expect(within(screen.getByLabelText('SKU')).getByRole('option', { name: 'SKU-100' })).toBeTruthy();
  expect(within(screen.getByLabelText('Depósito')).getByRole('option', { name: 'Depósito 100' })).toBeTruthy();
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
  await user.selectOptions(screen.getByLabelText('SKU'), 'sku-id');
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
  await user.selectOptions(screen.getByLabelText('SKU'), 'sku-id');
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
