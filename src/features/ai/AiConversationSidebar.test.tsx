import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import AiConversationSidebar from './AiConversationSidebar';

afterEach(cleanup);

const conversations = [
  { id: 'alpha', title: 'Estoque de dezembro' },
  { id: 'beta', title: 'Pedidos atrasados' },
];

function setup(selectedId: string | null = 'alpha') {
  const actions = {
    onCreate: vi.fn(),
    onSelect: vi.fn(),
    onRename: vi.fn(),
    onArchive: vi.fn(),
    onDelete: vi.fn(),
  };
  const sidebar = (activeId: string | null) => (
    <>
      <button type="button">Fora do workspace</button>
      <div className="ai-workspace">
        <AiConversationSidebar
          conversations={conversations}
          selectedId={activeId}
          busy={false}
          canCreate
          canManage={activeId !== null}
          {...actions}
        />
        <button type="button">Conteúdo principal</button>
      </div>
    </>
  );
  const view = render(sidebar(selectedId));
  return { ...view, actions, sidebar };
}

it('cria, busca e seleciona conversas com estado ativo', async () => {
  const user = userEvent.setup();
  const { actions } = setup();

  await user.click(screen.getByRole('button', { name: 'Novo chat' }));
  expect(actions.onCreate).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Estoque de dezembro' }).getAttribute('aria-current')).toBe('true');

  await user.type(screen.getByRole('searchbox', { name: 'Buscar conversas' }), 'pedidos');
  expect(screen.queryByRole('button', { name: 'Estoque de dezembro' })).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Pedidos atrasados' }));
  expect(actions.onSelect).toHaveBeenCalledWith('beta');
});

it('renomeia e arquiva a conversa ativa por ações contextuais rotuladas', async () => {
  const user = userEvent.setup();
  const { actions } = setup();

  await user.click(screen.getByRole('button', { name: 'Renomear Estoque de dezembro' }));
  const title = screen.getByRole('textbox', { name: 'Novo título da conversa' });
  await user.clear(title);
  await user.type(title, 'Inventário prioritário');
  await user.click(screen.getByRole('button', { name: 'Salvar título' }));
  expect(actions.onRename).toHaveBeenCalledWith('alpha', 'Inventário prioritário');

  await user.click(screen.getByRole('button', { name: 'Arquivar Estoque de dezembro' }));
  expect(actions.onArchive).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: 'Excluir Estoque de dezembro' })).toBeTruthy();
});

it('renomeia pelo ID capturado mesmo após mudar a seleção', async () => {
  const user = userEvent.setup();
  const { actions, rerender, sidebar } = setup();

  await user.click(screen.getByRole('button', { name: 'Renomear Estoque de dezembro' }));
  await user.clear(screen.getByRole('textbox', { name: 'Novo título da conversa' }));
  await user.type(screen.getByRole('textbox', { name: 'Novo título da conversa' }), 'Alpha renomeada');
  rerender(sidebar('beta'));
  await user.click(screen.getByRole('button', { name: 'Salvar título' }));

  expect(actions.onRename).toHaveBeenCalledWith('alpha', 'Alpha renomeada');
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Pedidos atrasados' }));
});

it('confirma o título exato e exclui pelo ID capturado mesmo após mudar a seleção', async () => {
  const user = userEvent.setup();
  const { actions, rerender, sidebar } = setup();

  await user.click(screen.getByRole('button', { name: 'Excluir Estoque de dezembro' }));
  expect(screen.getByRole('dialog', { name: 'Excluir conversa' }).textContent).toContain('Estoque de dezembro');

  rerender(sidebar('beta'));
  await user.click(screen.getByRole('button', { name: 'Excluir permanentemente' }));
  expect(actions.onDelete).toHaveBeenCalledWith('alpha');
});

it('mantém foco no modal de renomear, fecha com Escape e restaura o gatilho', async () => {
  const user = userEvent.setup();
  setup();
  const trigger = screen.getByRole('button', { name: 'Renomear Estoque de dezembro' });
  const background = screen.getByRole('button', { name: 'Conteúdo principal' });
  const outerBackground = screen.getByRole('button', { name: 'Fora do workspace' });
  await user.click(trigger);

  const input = screen.getByRole('textbox', { name: 'Novo título da conversa' });
  const cancel = screen.getByRole('button', { name: 'Cancelar' });
  const save = screen.getByRole('button', { name: 'Salvar título' });
  expect(document.activeElement).toBe(input);
  expect(background.hasAttribute('inert')).toBe(true);
  expect(outerBackground.hasAttribute('inert')).toBe(true);

  await user.tab();
  expect(document.activeElement).toBe(cancel);
  await user.tab();
  expect(document.activeElement).toBe(save);
  await user.tab();
  expect(document.activeElement).toBe(input);
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(save);
  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Renomear conversa' })).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(background.hasAttribute('inert')).toBe(false);
  expect(outerBackground.hasAttribute('inert')).toBe(false);
});

it('mantém foco no modal de excluir e restaura o gatilho ao cancelar', async () => {
  const user = userEvent.setup();
  setup();
  const trigger = screen.getByRole('button', { name: 'Excluir Estoque de dezembro' });
  await user.click(trigger);

  const cancel = screen.getByRole('button', { name: 'Cancelar' });
  const confirm = screen.getByRole('button', { name: 'Excluir permanentemente' });
  expect(document.activeElement).toBe(cancel);
  await user.tab();
  expect(document.activeElement).toBe(confirm);
  await user.tab();
  expect(document.activeElement).toBe(cancel);
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(confirm);
  await user.click(cancel);
  expect(document.activeElement).toBe(trigger);
});

it('preserva isolação e foco do modal de renomear ao ampliar a gaveta para desktop', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
  const user = userEvent.setup();
  setup();
  const toggle = screen.getByRole('button', { name: 'Abrir histórico de conversas' });
  const trigger = screen.getByRole('button', { name: 'Renomear Estoque de dezembro' });
  const background = screen.getByRole('button', { name: 'Conteúdo principal' });
  const outerBackground = screen.getByRole('button', { name: 'Fora do workspace' });

  await user.click(toggle);
  await user.click(trigger);
  const input = screen.getByRole('textbox', { name: 'Novo título da conversa' });
  const cancel = screen.getByRole('button', { name: 'Cancelar' });
  const save = screen.getByRole('button', { name: 'Salvar título' });

  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 801 });
  window.dispatchEvent(new Event('resize'));

  await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'));
  expect(document.activeElement).toBe(input);
  for (const element of [background, outerBackground]) {
    expect(element.hasAttribute('inert')).toBe(true);
    expect(element.getAttribute('aria-hidden')).toBe('true');
  }
  await user.tab();
  expect(document.activeElement).toBe(cancel);
  await user.tab();
  expect(document.activeElement).toBe(save);
  await user.tab();
  expect(document.activeElement).toBe(input);

  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Renomear conversa' })).toBeNull();
  expect(document.activeElement).toBe(trigger);
  for (const element of [background, outerBackground]) {
    expect(element.hasAttribute('inert')).toBe(false);
    expect(element.hasAttribute('aria-hidden')).toBe(false);
  }
});

it('preserva isolação e foco do modal de excluir ao ampliar a gaveta para desktop', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
  const user = userEvent.setup();
  setup();
  const toggle = screen.getByRole('button', { name: 'Abrir histórico de conversas' });
  const trigger = screen.getByRole('button', { name: 'Excluir Estoque de dezembro' });
  const background = screen.getByRole('button', { name: 'Conteúdo principal' });
  const outerBackground = screen.getByRole('button', { name: 'Fora do workspace' });

  await user.click(toggle);
  await user.click(trigger);
  const cancel = screen.getByRole('button', { name: 'Cancelar' });
  const confirm = screen.getByRole('button', { name: 'Excluir permanentemente' });

  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 801 });
  window.dispatchEvent(new Event('resize'));

  await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'));
  expect(document.activeElement).toBe(cancel);
  for (const element of [background, outerBackground]) {
    expect(element.hasAttribute('inert')).toBe(true);
    expect(element.getAttribute('aria-hidden')).toBe('true');
  }
  await user.tab();
  expect(document.activeElement).toBe(confirm);
  await user.tab();
  expect(document.activeElement).toBe(cancel);

  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Excluir conversa' })).toBeNull();
  expect(document.activeElement).toBe(trigger);
  for (const element of [background, outerBackground]) {
    expect(element.hasAttribute('inert')).toBe(false);
    expect(element.hasAttribute('aria-hidden')).toBe(false);
  }
});

it('mostra estado vazio claro quando não há histórico', () => {
  render(
    <AiConversationSidebar
      conversations={[]}
      selectedId={null}
      busy={false}
      canCreate
      canManage={false}
      onCreate={() => {}}
      onSelect={() => {}}
      onRename={() => {}}
      onArchive={() => {}}
      onDelete={() => {}}
    />,
  );
  expect(screen.getByText('Nenhuma conversa ainda.')).toBeTruthy();
});

it('gerencia entrada, Escape, seleção e restauração de foco na gaveta estreita', async () => {
  const user = userEvent.setup();
  const { actions } = setup();
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
  window.dispatchEvent(new Event('resize'));
  const toggle = screen.getByRole('button', { name: 'Abrir histórico de conversas' });
  const sidebar = screen.getByRole('complementary', { name: 'Histórico de conversas' });
  const background = screen.getByRole('button', { name: 'Conteúdo principal' });
  const outerBackground = screen.getByRole('button', { name: 'Fora do workspace' });

  expect(toggle.getAttribute('aria-controls')).toBe(sidebar.id);
  await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'));
  await user.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(sidebar.getAttribute('data-open')).toBe('true');
  const first = screen.getByRole('button', { name: 'Novo chat' });
  const last = screen.getByRole('button', { name: 'Pedidos atrasados' });
  expect(document.activeElement).toBe(first);
  expect(background.hasAttribute('inert')).toBe(true);
  expect(outerBackground.hasAttribute('inert')).toBe(true);
  await user.tab({ shift: true });
  expect(document.activeElement).toBe(last);
  await user.tab();
  expect(document.activeElement).toBe(first);
  await user.keyboard('{Escape}');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(toggle);
  expect(background.hasAttribute('inert')).toBe(false);
  expect(outerBackground.hasAttribute('inert')).toBe(false);

  await user.click(toggle);
  await user.click(screen.getByRole('button', { name: 'Pedidos atrasados' }));
  expect(actions.onSelect).toHaveBeenCalledWith('beta');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  expect(document.activeElement).toBe(toggle);
});

it('fecha a gaveta e limpa a isolação ao redimensionar para desktop', async () => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 600 });
  const user = userEvent.setup();
  setup();
  const toggle = screen.getByRole('button', { name: 'Abrir histórico de conversas' });
  const sidebar = screen.getByRole('complementary', { name: 'Histórico de conversas' });
  const background = screen.getByRole('button', { name: 'Conteúdo principal' });

  await user.click(toggle);
  expect(background.hasAttribute('inert')).toBe(true);

  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 801 });
  window.dispatchEvent(new Event('resize'));

  await waitFor(() => expect(toggle.getAttribute('aria-expanded')).toBe('false'));
  expect(sidebar.getAttribute('data-open')).toBe('false');
  expect(background.hasAttribute('inert')).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Estoque de dezembro' }));
});
