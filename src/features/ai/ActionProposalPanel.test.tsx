import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import ActionProposalPanel, { type ActionProposal } from './ActionProposalPanel';

const proposal: ActionProposal = {
  id: 'proposal', proposal_hash: 'a'.repeat(64), status: 'proposed', reinforced: false,
  expires_at: '2099-01-01T00:00:00Z', tool: 'inventory.command',
  preview: {
    title: 'Ajustar estoque', scope: 'SKU CANECA · Depósito Principal', affected: 1,
    changes: [{ label: 'Disponível', before: 8, after: 10 }],
    effect: 'O saldo central será alterado e sincronizado com os canais vinculados.',
    external_effect: 'Sincronização externa pendente após a alteração central.',
  },
};

afterEach(cleanup);

it('não cria um bloco vazio quando a conversa não tem propostas', () => {
  render(<ActionProposalPanel proposals={[]} execute={vi.fn()} onChanged={vi.fn()} />);
  expect(screen.queryByRole('region', { name: 'Propostas de ação' })).toBeNull();
});

it('mostra diferença exata e exige confirmação explícita antes de executar', async () => {
  const execute = vi.fn().mockResolvedValue({ status: 'succeeded', affected: 1 });
  render(<ActionProposalPanel proposals={[proposal]} execute={execute} onChanged={vi.fn()} />);
  expect(screen.getByText('Disponível: 8 → 10')).toBeTruthy();
  expect(screen.getByText(/Sincronização externa pendente/)).toBeTruthy();
  const button = screen.getByRole('button', { name: 'Confirmar e executar' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  await userEvent.click(screen.getByRole('checkbox', { name: /Li e confirmo/ }));
  await userEvent.click(button);
  await waitFor(() => expect(execute).toHaveBeenCalledWith('proposal', 'a'.repeat(64), false));
  expect(screen.getByRole('status').textContent).toMatch(/executada e verificada/i);
});

it('mostra todos os parâmetros materiais da prévia estruturada sem ocultar campos', () => {
  render(<ActionProposalPanel proposals={[{ ...proposal, tool: 'listings.change', preview: {
    ...proposal.preview,
    parameters: {
      operation: 'transfer', variation_id: 'variation-1', warehouse_id: 'origin-1',
      destination_warehouse_id: 'destination-1', quantity: 3, reservation_id: 'reservation-1',
      unit_cost_minor: 1299, receipt_source: 'purchase',
      pricing: { cost_minor: 900, target_margin_bps: 2500, marketplace_fee_bps: 1600,
        promotion: { name: 'Natal' }, rounding: 'nearest_cent' },
      commands: [{ kind: 'edit', account_id: 'account-1', external_listing_id: 'listing-1',
        external_variation_id: 'external-variation-1', variation_id: 'variation-1',
        payload: { title: 'Título novo', status: 'active' } }],
    },
  } }]} execute={vi.fn()} onChanged={vi.fn()} />);

  for (const expected of [
    'operation', 'transfer', 'destination_warehouse_id', 'destination-1', 'reservation_id',
    'unit_cost_minor', '1299', 'target_margin_bps', '2500', 'marketplace_fee_bps',
    'promotion', 'Natal', 'kind', 'edit', 'account_id', 'account-1', 'external_listing_id',
    'listing-1', 'external_variation_id', 'external-variation-1', 'variation_id', 'variation-1',
    'payload', 'Título novo',
  ]) expect(screen.getAllByText(expected, { exact: true }).length).toBeGreaterThan(0);
});

it('exige reforço textual para operação massiva ou destrutiva', async () => {
  const execute = vi.fn().mockResolvedValue({ status: 'partial_failure', affected: 2 });
  render(<ActionProposalPanel proposals={[{ ...proposal, reinforced: true,
    preview: { ...proposal.preview, affected: 25, destructive: true } }]} execute={execute} onChanged={vi.fn()} />);
  await userEvent.click(screen.getByRole('checkbox', { name: /Li e confirmo/ }));
  const button = screen.getByRole('button', { name: 'Confirmar e executar' }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  await userEvent.type(screen.getByLabelText('Digite CONFIRMAR para autorizar'), 'CONFIRMAR');
  await userEvent.click(button);
  await screen.findByText(/concluída parcialmente/i);
  expect(execute).toHaveBeenCalledWith('proposal', 'a'.repeat(64), true);
});

it.each([
  ['stale', 'A proposta ficou desatualizada'],
  ['expired', 'A proposta expirou'],
  ['failed', 'A execução falhou'],
])('não oferece execução para estado %s', (status, label) => {
  render(<ActionProposalPanel proposals={[{ ...proposal, status }]} execute={vi.fn()} onChanged={vi.fn()} />);
  expect(screen.getByText(new RegExp(label))).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Confirmar e executar' })).toBeNull();
});

it('falha fechada ao desmontar durante a confirmação', async () => {
  let finish!: (value: { status: string; affected?: number }) => void;
  const execute = vi.fn(() => new Promise<{ status: string; affected?: number }>(resolve => { finish = resolve; }));
  const changed = vi.fn();
  const view = render(<ActionProposalPanel proposals={[proposal]} execute={execute} onChanged={changed} />);
  await userEvent.click(screen.getByRole('checkbox', { name: /Li e confirmo/ }));
  await userEvent.click(screen.getByRole('button', { name: 'Confirmar e executar' }));
  view.unmount();
  finish({ status: 'succeeded', affected: 1 });
  await Promise.resolve();
  expect(changed).not.toHaveBeenCalled();
});

