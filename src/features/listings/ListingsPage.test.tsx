import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import '../../styles.css';
import { ListingTable, ListingWorkspace, filterListings, isValidPrice, type Listing } from './ListingsPage';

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
  expect(request).toHaveBeenCalledWith(listings[0], 'price', { price_minor: 3150 });
  expect(screen.getByText(/R\$\s*29,90/)).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Pausar Caneca azul' }));
  expect(request).toHaveBeenLastCalledWith(listings[0], 'status', { status: 'paused' });
});

it('mantém a tabela e os controles de alteração dentro da largura disponível', () => {
  render(<ListingTable listings={listings} requestCommand={vi.fn(async()=>undefined)} />);
  const table=screen.getByRole('table');
  const actions=screen.getByLabelText('Novo preço de Caneca azul').closest('.inline-actions');
  expect(getComputedStyle(table).tableLayout).toBe('fixed');
  expect(getComputedStyle(table).width).toBe('100%');
  expect(getComputedStyle(actions!).flexWrap).toBe('wrap');
});

it('abre o editor real pelo fluxo de anúncios com capacidades da conta', async () => {
  const preview=vi.fn(async()=>({token:'t',hash:'h',affected:1,expires_at:'2099-01-01'}));
  render(<ListingWorkspace listings={[listings[0]]} capabilities={{ 'ML:a': ['listing.edit', 'price.write'] }}
    requestCommand={vi.fn(async()=>undefined)}
    previewCommand={preview}
    applyCommand={vi.fn(async()=>({affected:1}))} />);
  expect(screen.getByRole('region', { name: 'Anúncios do canal' })).toBeTruthy();
  await userEvent.click(screen.getByRole('button', { name: 'Editar Caneca azul' }));
  expect(screen.getByRole('group', { name: 'Editor do anúncio' })).toBeTruthy();
  expect((screen.getByLabelText('Título') as HTMLInputElement).disabled).toBe(false);
  await userEvent.click(screen.getByRole('button', { name: 'Pré-visualizar alteração' }));
  expect(preview).toHaveBeenCalledWith('org',[{
    channel:'ML',account_id:'a',external_listing_id:'MLB1',external_variation_id:'V1',kind:'edit',
    idempotency_key:expect.any(String),payload:{title:'Caneca azul',description:'',images:[],attributes:{},
      variations:[],status:'active'},
  }]);
});
