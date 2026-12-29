import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import DispatchPreview, { type DispatchPreviewData } from './DispatchPreview';

afterEach(cleanup);

const preview: DispatchPreviewData = {
  kind: 'label', printer: 'Zebra ZD220', day: '2026-12-28', count: 12,
  reprint: false, progress: 'Conferindo envios no Mercado Livre',
};
const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==';
const confirmButton = () => screen.getByRole<HTMLButtonElement>('button', { name: /Confirmar/ });

it('aguarda o carregamento do PNG atual antes de confirmar a impressão', () => {
  const actions = { onCancel: vi.fn(), onConfirm: vi.fn() };
  const { rerender } = render(<DispatchPreview preview={preview} {...actions} />);
  expect(screen.getByRole('dialog', { name: /etiquetas/i }).getAttribute('aria-modal')).toBe('true');
  expect(screen.getByRole('status').textContent).toContain(preview.progress);
  expect(screen.getByText('Zebra ZD220')).toBeTruthy();
  expect(screen.getByText(/Mercado Livre pode marcar as etiquetas como impressas/)).toBeTruthy();
  expect(screen.getByText('28/12/2026')).toBeTruthy();
  expect(screen.getByText('12 envios')).toBeTruthy();
  expect(screen.queryByRole('img')).toBeNull();
  expect(confirmButton().disabled).toBe(true);

  rerender(<DispatchPreview preview={{ ...preview, image, from: 0, total: 12 }} {...actions} />);
  const page = screen.getByRole('img', { name: /etiqueta/i });
  expect(page.getAttribute('src')).toBe('data:image/png;base64,' + image);
  expect(screen.getByText('Envio 1 de 12')).toBeTruthy();
  fireEvent.click(confirmButton());
  expect(actions.onConfirm).not.toHaveBeenCalled();
  fireEvent.load(page);
  expect(confirmButton().disabled).toBe(false);

  rerender(<DispatchPreview preview={{ ...preview, image: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAACklEQVR4nGP4DwABAQEAsTj2FAAAAABJRU5ErkJggg==' }} {...actions} />);
  expect(confirmButton().disabled).toBe(true);
  fireEvent.load(screen.getByRole('img'));
  fireEvent.click(confirmButton());
  expect(actions.onConfirm).toHaveBeenCalledTimes(1);
  expect(actions.onCancel).not.toHaveBeenCalled();
});

it('Zebra distingue o ZPL II do PDF de referência sem tratar a quantidade de envios como páginas', () => {
  render(<DispatchPreview preview={{ ...preview, count: 2, total: 2, image, verified: true }} onCancel={vi.fn()} onConfirm={vi.fn()} />);
  expect(screen.getByText('2 envios')).toBeTruthy();
  expect(screen.getByText('Sincronização verificada')).toBeTruthy();
  expect(screen.getByText('2 etiquetas · 2 posições na Brother')).toBeTruthy();
  expect(screen.getByText(/Mercado Livre pode marcar/)).toBeTruthy();
  expect(screen.getByText('2 arquivos ZPL II')).toBeTruthy();
  expect(screen.getByText('Impressão em ZPL II')).toBeTruthy();
  expect(screen.getByText(/Prévia da primeira etiqueta a imprimir/i)).toBeTruthy();
  expect(screen.getByRole('img', { name: /Envio 1 de 2/ })).toBeTruthy();
  expect(screen.queryByText(/Página 1 de 2|2 páginas/i)).toBeNull();
  expect(confirmButton().textContent).toBe('Confirmar impressão do lote completo');
});

it('Zebra retoma pelo envio seguinte e distingue a reimpressão completa da parcial', () => {
  const data = { ...preview, image, reprint: true, count: 3, total: 3 };
  const actions = { onCancel: vi.fn(), onConfirm: vi.fn() };
  const { rerender } = render(<DispatchPreview preview={{ ...data, from: 2 }} {...actions} />);
  expect(screen.getByText('Envio 3 de 3')).toBeTruthy();
  expect(screen.getByText('1 arquivo ZPL II')).toBeTruthy();
  expect(screen.getByText(/versão em PDF do mesmo envio/)).toBeTruthy();
  expect(confirmButton().textContent).toBe('Confirmar reimpressão do restante do lote');
  expect(confirmButton().getAttribute('aria-describedby')).toBe(screen.getByRole('alert').id);

  rerender(<DispatchPreview preview={{ ...data, from: 0 }} {...actions} />);
  expect(confirmButton().textContent).toBe('Confirmar reimpressão do lote completo');
});

it('Brother explica quando os dois envios do lote cabem em uma página A4', () => {
  const onConfirm = vi.fn();
  render(<DispatchPreview preview={{ ...preview, kind: 'sheet', printer: 'Brother DCP-T530DW',
    count: 2, total: 1, image, verified: true }} onCancel={vi.fn()} onConfirm={onConfirm} />);
  expect(screen.getByText('2 envios')).toBeTruthy();
  expect(screen.getByText('Posições do lote verificadas')).toBeTruthy();
  expect(screen.getByText(/Cada posição corresponde aos pedidos do respectivo envio/)).toBeTruthy();
  expect(screen.getByText(/mesmo PDF A4 que será enviado à Brother/)).toBeTruthy();
  expect(screen.queryByText(/etiqueta|ZPL|sincronização|duplicidades|divergências/i)).toBeNull();
  expect(screen.getByText('1 página')).toBeTruthy();
  expect(screen.getByText(/2 envios cabem em uma única página A4/)).toBeTruthy();
  expect(screen.getByText(/prévia mostra apenas a primeira página a imprimir/i)).toBeTruthy();
  const page = screen.getByRole('img', { name: /Página 1 de 1/ });
  expect(page.getAttribute('src')).toBe('data:image/png;base64,' + image);
  fireEvent.load(page);
  fireEvent.click(screen.getByRole('button', { name: 'Confirmar impressão do lote completo' }));
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

it('Brother só confirma as posições após a verificação e mantém a posição da reimpressão individual', () => {
  const data: DispatchPreviewData = { ...preview, kind: 'sheet', printer: 'Brother DCP-T530DW',
    reprint: true, individual: 7, progress: 'Preparando prévia…' };
  const actions = { onCancel: vi.fn(), onConfirm: vi.fn() };
  const { rerender } = render(<DispatchPreview preview={data} {...actions} />);
  expect(screen.queryByText(/etiqueta|ZPL|posições do lote verificadas/i)).toBeNull();

  rerender(<DispatchPreview preview={{ ...data, image, verified: true, total: 1 }} {...actions} />);
  expect(screen.getByRole('img', { name: /Posição #007/ })).toBeTruthy();
  expect(screen.getByText('Somente a posição #007 será enviada.')).toBeTruthy();
  expect(screen.getByText(/PDF A4/)).toBeTruthy();
  expect(screen.queryByText(/etiqueta|ZPL|primeira página|cabem/i)).toBeNull();
});

it('destaca a reimpressão, mostra a primeira página restante e permite ampliar e ajustar a folha', async () => {
  const user = userEvent.setup();
  render(<DispatchPreview preview={{ ...preview, kind: 'sheet', printer: 'Brother DCP-T530DW',
    reprint: true, image, from: 2, total: 5 }} onCancel={vi.fn()} onConfirm={vi.fn()} />);
  expect(screen.getByRole('alert').textContent).toMatch(/reimpressão.*fila do Windows/i);
  expect(screen.getByText('Brother DCP-T530DW')).toBeTruthy();
  expect(screen.queryByText(/Mercado Livre pode marcar|Posições do lote verificadas/)).toBeNull();
  expect(screen.getByText('Página 3 de 5')).toBeTruthy();
  expect(screen.getByText('3 páginas')).toBeTruthy();
  const page = screen.getByRole('img', { name: /folha A4/i });
  fireEvent.load(page);
  await user.click(screen.getByRole('button', { name: /Ampliar/ }));
  expect(page.classList.contains('is-zoomed')).toBe(true);
  await user.click(screen.getByRole('button', { name: /Ajustar/ }));
  expect(page.classList.contains('is-zoomed')).toBe(false);
  expect(confirmButton().textContent).toBe('Confirmar reimpressão do restante do lote');
});

it('bloqueia a impressão se a imagem falhar ou houver erro de preparação', () => {
  const actions = { onCancel: vi.fn(), onConfirm: vi.fn() };
  const { rerender } = render(<DispatchPreview preview={{ ...preview, image }} {...actions} />);
  fireEvent.error(screen.getByRole('img'));
  expect(screen.getByRole('alert').textContent).toMatch(/imagem/i);
  expect(confirmButton().disabled).toBe(true);

  const error = 'Falha ao conferir o lote.';
  rerender(<DispatchPreview preview={{ ...preview, error }} {...actions} />);
  expect(screen.getByRole('alert').textContent).toBe(error);
  expect(screen.queryByRole('status')).toBeNull();
  expect(confirmButton().disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
  expect(actions.onCancel).toHaveBeenCalledTimes(1);
  expect(actions.onConfirm).not.toHaveBeenCalled();
});

it('mantém o foco no diálogo, cancela com Escape durante a preparação e devolve o foco', async () => {
  const user = userEvent.setup();
  const onCancel = vi.fn();
  render(<button>Imprimir etiquetas</button>);
  const trigger = screen.getByRole('button');
  trigger.focus();
  const { unmount } = render(<DispatchPreview preview={preview} onCancel={onCancel} onConfirm={vi.fn()} />);
  const close = screen.getByRole('button', { name: /Fechar/ });
  expect(document.activeElement).toBe(close);
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancelar' }));
  await user.tab();
  expect(document.activeElement).toBe(close);
  await user.keyboard('{Escape}');
  expect(onCancel).toHaveBeenCalledTimes(1);
  unmount();
  expect(document.activeElement).toBe(trigger);
});
