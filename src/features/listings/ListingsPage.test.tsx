import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ListingTable, filterListings, isValidPrice, type Listing } from './ListingsPage';

const listings: Listing[] = [
  { organization_id: 'org', channel: 'ML', account_id: 'a', account_name: 'Principal',
    external_listing_id: 'MLB1', external_variation_id: 'V1', title: 'Caneca azul',
    price: 29.9, status: 'active', variation_id: 'sku', sku: 'CAN-AZ', available: 8 },
  { organization_id: 'org', channel: 'Shopee', account_id: 'b', account_name: 'Shopee',
    external_listing_id: 'SH1', external_variation_id: 'V2', title: 'Copo vermelho',
    price: 18, status: 'paused', variation_id: null, sku: null, available: null },
];

afterEach(cleanup);

it('filtra anúncios por texto, canal e status', () => {
  expect(filterListings(listings, 'caneca', 'ML', 'active')).toEqual([listings[0]]);
  expect(filterListings(listings, 'SH1', 'Shopee', 'paused')).toEqual([listings[1]]);
  expect(filterListings(listings, 'inexistente', '', '')).toEqual([]);
});

it('aceita no máximo duas casas decimais no preço',()=>{
  expect(isValidPrice('10.99')).toBe(true);
  expect(isValidPrice('10.999')).toBe(false);
  expect(isValidPrice('-1')).toBe(false);
});

it('solicita preço e pausa sem alterar o valor confirmado localmente', async () => {
  const request = vi.fn(async () => undefined);
  render(<ListingTable listings={listings} requestCommand={request} />);
  const price = screen.getByLabelText<HTMLInputElement>('Novo preço de Caneca azul');
  await userEvent.clear(price);
  await userEvent.type(price, '31.50');
  await userEvent.click(screen.getByRole('button', { name: 'Solicitar preço de Caneca azul' }));
  expect(request).toHaveBeenCalledWith(listings[0], 'price', { price: 31.5 });
  expect(screen.getByText(/R\$\s*29,90/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Pausar Caneca azul' }));
  expect(request).toHaveBeenLastCalledWith(listings[0], 'status', { status: 'paused' });
});
