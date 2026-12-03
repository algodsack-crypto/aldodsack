import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { useState } from 'react';
import AiChatSettings from './AiChatSettings';
import AiConversationSidebar from './AiConversationSidebar';

afterEach(cleanup);

function SettingsHarness({
  onRefresh = vi.fn(),
  onAuthenticate = vi.fn(),
  authenticated = true,
  connection = 'Conectado',
  models = [
    { slug: 'a', displayName: 'Modelo A' },
    { slug: 'b', displayName: 'Modelo B' },
  ],
}: {
  onRefresh?: () => void;
  onAuthenticate?: () => void;
  authenticated?: boolean;
  connection?: string;
  models?: Array<{ slug: string; displayName: string }>;
}) {
  const [model, setModel] = useState('b');
  return <AiChatSettings
    authenticated={authenticated}
    connection={connection}
    account="user@example.test · Equipe"
    models={models}
    model={models.some(item => item.slug === model) ? model : ''}
    busy={false}
    onModelChange={setModel}
    onRefreshModels={onRefresh}
    onAuthenticate={onAuthenticate}
  />;
}

it('mostra status, conta, autenticação e modelos na superfície compacta', async () => {
  const user = userEvent.setup();
  const onRefresh = vi.fn();
  const onAuthenticate = vi.fn();
  render(<SettingsHarness onRefresh={onRefresh} onAuthenticate={onAuthenticate} />);

  await user.click(screen.getByRole('button', { name: 'Configurações da IA' }));

  const dialog = screen.getByRole('dialog', { name: 'Configurações da IA' });
  expect(dialog.textContent).toContain('Conectado');
  expect(dialog.textContent).toContain('user@example.test · Equipe');
  expect(screen.getByRole('option', { name: 'Modelo A' })).toBeTruthy();
  expect((screen.getByLabelText('Modelo selecionado') as HTMLSelectElement).value).toBe('b');

  await user.selectOptions(screen.getByLabelText('Modelo selecionado'), 'a');
  expect((screen.getByLabelText('Modelo selecionado') as HTMLSelectElement).value).toBe('a');
  await user.click(screen.getByRole('button', { name: 'Atualizar modelos' }));
  expect(onRefresh).toHaveBeenCalledTimes(1);
  await user.click(screen.getByRole('button', { name: 'Gerenciar autenticação completa' }));
  expect(onAuthenticate).toHaveBeenCalledTimes(1);
});

it.each([
  ['autenticada sem modelos', true, 'Nenhum modelo disponível nesta conta.', 'Autorizada neste dispositivo'],
  ['autenticada com cota limitada', true, 'Limite atingido. Aguarde a renovação da cota.', 'Autorizada neste dispositivo'],
  ['com reconexão necessária', false, 'Reconexão necessária. Autorize a conta novamente.', 'Não autorizada neste dispositivo'],
  ['desconectada', false, 'Conta ChatGPT/Codex não conectada.', 'Não autorizada neste dispositivo'],
])('mantém autenticação explícita quando a sessão está %s', async (_case, authenticated, connection, authentication) => {
  const user = userEvent.setup();
  render(<SettingsHarness authenticated={authenticated} connection={connection} models={[]} />);

  await user.click(screen.getByRole('button', { name: 'Configurações da IA' }));

  expect(screen.getByRole('status').textContent).toContain(connection);
  expect(screen.getByRole('status').textContent).toContain(authentication);
});

it('permite percorrer e usar o fundo, e fecha com Escape restaurando o gatilho', async () => {
  const user = userEvent.setup();
  const background = vi.fn();
  render(<>
    <SettingsHarness />
    <button type="button" onClick={background}>Ação de fundo</button>
  </>);
  const trigger = screen.getByRole('button', { name: 'Configurações da IA' });

  await user.click(trigger);
  expect(document.activeElement).toBe(trigger);
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fechar configurações da IA' }));
  await user.tab();
  expect(document.activeElement).toBe(screen.getByLabelText('Modelo selecionado'));
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Atualizar modelos' }));
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Gerenciar autenticação completa' }));
  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Ação de fundo' }));
  await user.click(screen.getByRole('button', { name: 'Ação de fundo' }));
  expect(background).toHaveBeenCalledOnce();
  expect(screen.getByRole('dialog', { name: 'Configurações da IA' })).toBeTruthy();

  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Configurações da IA' })).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it('deixa somente o modal de conversa no topo tratar Escape e permanece aberta', async () => {
  const user = userEvent.setup();
  render(<div className="ai-workspace">
    <SettingsHarness />
    <AiConversationSidebar
      conversations={[{ id: 'alpha', title: 'Alpha' }]}
      selectedId="alpha"
      busy={false}
      canCreate
      canManage
      onCreate={() => {}}
      onSelect={() => {}}
      onRename={() => {}}
      onArchive={() => {}}
      onDelete={() => {}}
    />
  </div>);
  const settingsTrigger = screen.getByRole('button', { name: 'Configurações da IA' });
  await user.click(settingsTrigger);
  await user.click(screen.getByRole('button', { name: 'Renomear Alpha' }));
  expect(document.querySelector('.ai-settings-surface')).toBeTruthy();
  expect(screen.getByRole('dialog', { name: 'Renomear conversa' })).toBeTruthy();

  await user.keyboard('{Escape}');

  expect(screen.queryByRole('dialog', { name: 'Renomear conversa' })).toBeNull();
  expect(screen.getByRole('dialog', { name: 'Configurações da IA' })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Renomear Alpha' }));

  await user.keyboard('{Escape}');
  expect(screen.queryByRole('dialog', { name: 'Configurações da IA' })).toBeNull();
  expect(document.activeElement).toBe(settingsTrigger);
});

it('devolve o foco ao gatilho quando fecha as configurações', async () => {
  const user = userEvent.setup();
  render(<SettingsHarness />);
  const trigger = screen.getByRole('button', { name: 'Configurações da IA' });

  await user.click(trigger);
  await user.click(screen.getByRole('button', { name: 'Fechar configurações da IA' }));

  expect(screen.queryByRole('dialog', { name: 'Configurações da IA' })).toBeNull();
  expect(document.activeElement).toBe(trigger);
});
