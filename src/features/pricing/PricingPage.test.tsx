import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import PricingPage, { PricingEditor, type PriceItem } from './PricingPage';

const { rpc, tableRows } = vi.hoisted(() => ({ rpc: vi.fn(), tableRows: {
  organizations: [{ id: 'org', name: 'Loja' }],
  catalog_items: [{ organization_id: 'org', variation_id: 'real', sku: 'SKU-REAL', custo_centavos: 450 }],
  price_settings: [{ organization_id: 'org', variation_id: 'real', channel: 'central', price_minor: 1000, minimum_price_minor: 800, cost_minor: 450 }],
} as Record<string, Record<string, unknown>[]> }));
vi.mock('../../lib/supabase', () => ({ supabase: { rpc, from: (table: string) => ({ select: () => {
  let data = tableRows[table] ?? []; let from=0;let to=99; const builder = { order: () => builder, eq: (column: string, value: string) => {
    data = data.filter(row => row[column] === value); return builder; }, range: (start:number,end:number) => {from=start;to=end;return builder;},
  then: (resolve: (result: { data: Record<string, unknown>[]; error: null }) => void) => Promise.resolve({ data:data.slice(from,to+1), error: null }).then(resolve) };
  return builder;
} }) } }));

afterEach(cleanup);

const items: PriceItem[] = [
  { variation_id: 'v1', sku: 'SKU-1', price_minor: 1000, minimum_price_minor: 800, cost_minor: 500 },
  { variation_id: 'v2', sku: 'SKU-2', price_minor: 2000, minimum_price_minor: 1500, cost_minor: 900 },
];

it('carrega os SKUs reais da organização e nunca oferece prévia vazia', async () => {
  render(<PricingPage />);
  expect(await screen.findByLabelText('Novo preço de SKU-REAL')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Pré-visualizar 0 preços' })).toBeNull();
});

it('pré-visualiza a contagem e exige confirmação explícita antes de aplicar preços', async () => {
  const preview = vi.fn(async () => ({
    token: 'token', hash: 'hash', expires_at: '2099-01-01T00:00:00Z', affected: 2,
    items: [
      { variation_id: 'v1', price_minor: 1200, profit_minor: 500 },
      { variation_id: 'v2', price_minor: 2200, profit_minor: 900 },
    ],
  }));
  const apply = vi.fn(async () => ({ affected: 2 }));
  render(<PricingEditor organizationId="org" items={items} previewChanges={preview} applyChanges={apply} />);
  const user = userEvent.setup();

  await user.clear(screen.getByLabelText('Novo preço de SKU-1'));
  await user.type(screen.getByLabelText('Novo preço de SKU-1'), '12,00');
  await user.clear(screen.getByLabelText('Novo preço de SKU-2'));
  await user.type(screen.getByLabelText('Novo preço de SKU-2'), '22,00');
  await user.click(screen.getByRole('button', { name: 'Pré-visualizar 2 preços' }));

  expect(preview).toHaveBeenCalledWith('org', expect.arrayContaining([
    expect.objectContaining({ variation_id: 'v1', price_minor: 1200 }),
    expect.objectContaining({ variation_id: 'v2', price_minor: 2200 }),
  ]));
  expect(await screen.findByText('2 registros afetados')).toBeTruthy();
  const confirm = screen.getByLabelText('Confirmo a alteração de 2 preços');
  const applyButton = screen.getByRole('button', { name: 'Aplicar preços' });
  expect((applyButton as HTMLButtonElement).disabled).toBe(true);
  await user.click(confirm);
  await user.click(applyButton);
  expect(apply).toHaveBeenCalledWith('org', 'token', 'hash');
  expect(await screen.findByText('2 preços enviados com histórico imutável.')).toBeTruthy();
});

it('bloqueia no cliente preço menor que o mínimo', async () => {
  const preview = vi.fn();
  render(<PricingEditor organizationId="org" items={[items[0]]} previewChanges={preview} applyChanges={vi.fn()} />);
  const user = userEvent.setup();
  await user.clear(screen.getByLabelText('Novo preço de SKU-1'));
  await user.type(screen.getByLabelText('Novo preço de SKU-1'), '7,99');
  await user.click(screen.getByRole('button', { name: 'Pré-visualizar 1 preço' }));
  expect(preview).not.toHaveBeenCalled();
  expect(screen.getByRole('alert').textContent).toContain('preço mínimo');
});
