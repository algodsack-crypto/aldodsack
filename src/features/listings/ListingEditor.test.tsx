import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { ListingEditor, type EditableListing } from './ListingEditor';

afterEach(cleanup);

const listing: EditableListing = {
  organization_id: 'org', channel: 'ML', account_id: 'account', external_listing_id: 'MLB1',
  external_variation_id: 'V1', title: 'Caneca', description: '', images: [], attributes: {},
  variations: [], price_minor: 2990, status: 'active',
};

it('edita campos completos somente conforme capacidades e confirma a prévia', async () => {
  const preview = vi.fn(async (_organizationId:string,_commands:Record<string,unknown>[]) =>
    ({ token: 't', hash: 'h', affected: 1, expires_at: '2099-01-01T00:00:00Z' }));
  const apply = vi.fn(async () => ({ affected: 1 }));
  render(<ListingEditor listing={listing} capabilities={['listing.edit', 'price.write']}
    previewCommand={preview} applyCommand={apply} />);
  const user = userEvent.setup();

  await user.clear(screen.getByLabelText('Título'));
  await user.type(screen.getByLabelText('Título'), 'Caneca azul');
  await user.type(screen.getByLabelText('Descrição'), 'Cerâmica');
  await user.type(screen.getByLabelText('Imagens'), 'https://example.com/a.jpg');
  fireEvent.change(screen.getByLabelText('Atributos'), { target: { value: '{"cor":"azul"}' } });
  fireEvent.change(screen.getByLabelText('Variações'), { target: { value: '[{"sku":"AZ"}]' } });
  await user.clear(screen.getByLabelText('Preço'));
  await user.type(screen.getByLabelText('Preço'), '31,50');
  await user.selectOptions(screen.getByLabelText('Status'), 'paused');
  await user.click(screen.getByRole('button', { name: 'Pré-visualizar alteração' }));

  expect(preview).toHaveBeenCalledWith('org', [expect.objectContaining({
    channel: 'ML', external_listing_id: 'MLB1', kind: 'edit', idempotency_key: expect.any(String),
    payload: expect.objectContaining({ title: 'Caneca azul', description: 'Cerâmica', price_minor: 3150, status: 'paused' }),
  })]);
  expect(await screen.findByText('1 anúncio afetado')).toBeTruthy();
  const applyButton = screen.getByRole('button', { name: 'Confirmar e enfileirar' });
  expect((applyButton as HTMLButtonElement).disabled).toBe(true);
  await user.click(screen.getByLabelText('Confirmo a alteração de 1 anúncio'));
  await user.click(applyButton);
  expect(apply).toHaveBeenCalledWith('org', 't', 'h');
});

it('mantém a chave idempotente em reenvios e troca para um novo comando', async () => {
  const preview = vi.fn(async (_organizationId:string,_commands:Record<string,unknown>[]) =>
    ({ token: 't', hash: 'h', affected: 1, expires_at: '2099-01-01T00:00:00Z' }));
  render(<ListingEditor listing={listing} capabilities={['listing.edit', 'price.write']}
    previewCommand={preview} applyCommand={vi.fn(async () => ({ affected: 1 }))} />);
  const user = userEvent.setup();

  await user.click(screen.getByRole('button', { name: 'Pré-visualizar alteração' }));
  await user.click(screen.getByRole('button', { name: 'Pré-visualizar alteração' }));
  const first = (preview.mock.calls[0][1][0] as { idempotency_key: string }).idempotency_key;
  const retry = (preview.mock.calls[1][1][0] as { idempotency_key: string }).idempotency_key;
  expect(first).toBeTruthy();
  expect(retry).toBe(first);

  await user.type(screen.getByLabelText('Título'), ' nova');
  await user.click(screen.getByRole('button', { name: 'Pré-visualizar alteração' }));
  expect((preview.mock.calls[2][1][0] as { idempotency_key: string }).idempotency_key).not.toBe(first);
});

it('permite editar campos sem preço usando apenas listing.edit', async () => {
  const preview = vi.fn(async (_organizationId:string,_commands:Record<string,unknown>[]) =>
    ({ token: 't', hash: 'h', affected: 1, expires_at: '2099-01-01T00:00:00Z' }));
  render(<ListingEditor listing={listing} capabilities={['listing.edit']}
    previewCommand={preview} applyCommand={vi.fn(async () => ({ affected: 1 }))} />);

  await userEvent.type(screen.getByLabelText('Título'), ' azul');
  await userEvent.click(screen.getByRole('button', { name: 'Pré-visualizar alteração' }));

  const payload=(preview.mock.calls[0][1][0] as {payload:Record<string,unknown>}).payload;
  expect(payload.title).toBe('Caneca azul');
  expect(payload).not.toHaveProperty('price_minor');
  expect((screen.getByLabelText('Preço') as HTMLInputElement).disabled).toBe(true);
});

it('bloqueia preço alterado quando price.write deixa de estar disponível', async () => {
  const preview=vi.fn(async()=>({token:'t',hash:'h',affected:1,expires_at:'2099-01-01T00:00:00Z'}));
  const view=render(<ListingEditor listing={listing} capabilities={['listing.edit','price.write']}
    previewCommand={preview} applyCommand={vi.fn(async()=>({affected:1}))} />);
  const price=screen.getByLabelText('Preço');
  await userEvent.clear(price);
  await userEvent.type(price,'31,50');

  view.rerender(<ListingEditor listing={listing} capabilities={['listing.edit']}
    previewCommand={preview} applyCommand={vi.fn(async()=>({affected:1}))} />);

  expect(screen.getByRole('alert').textContent).toContain('permissão para alterar preços');
  expect((screen.getByRole('button',{name:'Pré-visualizar alteração'}) as HTMLButtonElement).disabled).toBe(true);
  expect(preview).not.toHaveBeenCalled();
});

it('explica e bloqueia campos sem capacidade da conta', () => {
  render(<ListingEditor listing={listing} capabilities={[]} previewCommand={vi.fn()} applyCommand={vi.fn()} />);
  expect((screen.getByLabelText('Título') as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByLabelText('Descrição') as HTMLTextAreaElement).disabled).toBe(true);
  expect((screen.getByLabelText('Preço') as HTMLInputElement).disabled).toBe(true);
  expect((screen.getByRole('button', { name: 'Pré-visualizar alteração' }) as HTMLButtonElement).disabled).toBe(true);
  expect(screen.getByText('A conta não permite editar anúncios.')).toBeTruthy();
  expect(screen.getByText('A conta não permite alterar preços.')).toBeTruthy();
});
