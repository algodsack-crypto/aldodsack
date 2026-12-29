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

it('Zebra confirma somente após validar os arquivos, sem imagem nem prévia', () => {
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

  rerender(<DispatchPreview preview={{ ...preview, from: 0, total: 12 }} {...actions} />);
  fireEvent.click(confirmButton());
  expect(actions.onConfirm).not.toHaveBeenCalled();
  rerender(<DispatchPreview preview={{ ...preview, from: 0, total: 12, verified: true }} {...actions} />);
  expect(screen.queryByRole('img')).toBeNull();
  expect(screen.queryByRole('button',{name:'Ampliar'})).toBeNull();
  expect(screen.queryByText(/prévia|PDF/i)).toBeNull();
  expect(confirmButton().disabled).toBe(false);
  fireEvent.click(confirmButton());
  expect(actions.onConfirm).toHaveBeenCalledTimes(1);
  expect(actions.onCancel).not.toHaveBeenCalled();
});

it('Zebra mantém o bloqueio se o ZPL falhar',()=>{
  render(<DispatchPreview preview={{ ...preview, error:'Etiqueta divergente no envio 001.' }} onCancel={vi.fn()} onConfirm={vi.fn()} />);
  expect(screen.getByRole('alert').textContent).toContain('001');
  expect(confirmButton().disabled).toBe(true);
});

it('Zebra retoma pelo envio seguinte e distingue a reimpressão completa da parcial', () => {
  const data = { ...preview, verified: true, reprint: true, count: 3, total: 3 };
  const actions = { onCancel: vi.fn(), onConfirm: vi.fn() };
  const { rerender } = render(<DispatchPreview preview={{ ...data, from: 2 }} {...actions} />);
  expect(screen.getByText('Envio 3 de 3')).toBeTruthy();
  expect(screen.getByText('1 arquivo ZPL II')).toBeTruthy();
  expect(screen.queryByText(/PDF/)).toBeNull();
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
  const { rerender } = render(<DispatchPreview preview={{ ...preview, kind:'sheet', image }} {...actions} />);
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

it('distingue folhas físicas, documentos e posições e permite excluir somente o DANFE',()=>{
  const onConfirm=vi.fn();
  render(<DispatchPreview preview={{...preview,verified:true,count:4,total:4,from:1,danfes:1,declarations:1}}
    onCancel={vi.fn()} onConfirm={onConfirm}/>);
  expect(screen.getByText('5 folhas ZPL II')).toBeTruthy();
  expect(screen.getByText('1 declaração de conteúdo')).toBeTruthy();
  expect(screen.getByText(/1 envio sem segunda folha/)).toBeTruthy();
  fireEvent.click(screen.getByRole('checkbox',{name:/Incluir 1 DANFE simplificado/}));
  expect(screen.getByText('4 folhas ZPL II')).toBeTruthy();
  fireEvent.click(confirmButton());
  expect(onConfirm).toHaveBeenCalledWith(false);
});

it('a confirmação conjunta exibe folhas e etiquetas e aguarda o PDF real da Brother',()=>{
  const onConfirm=vi.fn();
  render(<DispatchPreview preview={{...preview,kind:'both',printer:'Zebra + Brother',verified:true,
    image,from:0,total:12,sheetFrom:0,sheetTotal:2,danfes:12,progress:''}} onConfirm={onConfirm} onCancel={vi.fn()}/>);
  expect(screen.getByText('24 folhas ZPL II')).toBeTruthy();
  expect(screen.getByText('Folhas A4')).toBeTruthy();
  expect(confirmButton().disabled).toBe(true);
  fireEvent.load(screen.getByRole('img',{name:/Página 1 de 2/}));
  expect(screen.getByText(/O lote será encerrado/)).toBeTruthy();
  fireEvent.click(confirmButton());
  expect(onConfirm).toHaveBeenCalledWith(true);
});
