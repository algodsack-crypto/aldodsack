import Icon from '../../components/Icon';
import { useEffect, useRef, useState } from 'react';
import type { ChatGptModel } from '../../lib/chatgpt';

type Props = {
  authenticated: boolean;
  connection: string;
  account: string;
  models: ChatGptModel[];
  model: string;
  busy: boolean;
  onModelChange: (model: string) => void;
  onRefreshModels: () => void;
  onAuthenticate: () => void;
};

export default function AiChatSettings({
  authenticated,
  connection,
  account,
  models,
  model,
  busy,
  onModelChange,
  onRefreshModels,
  onAuthenticate,
}: Props) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const close = () => {
    setOpen(false);
    trigger.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      close();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open]);

  return <div className="ai-chat-settings">
    <button
      ref={trigger}
      type="button"
      className="ai-settings-trigger"
      aria-label="Configurações da IA"
      aria-expanded={open}
      onClick={() => setOpen(value => !value)}
    >
      <Icon name="settings" size={18} />
    </button>
    {open && <section className="ai-settings-surface" role="dialog" aria-label="Configurações da IA">
      <header>
        <h3>Configurações da IA</h3>
        <button type="button" className="ai-settings-close" aria-label="Fechar configurações da IA" onClick={close}>×</button>
      </header>
      <dl className="ai-settings-status" role="status">
        <dt>Conexão ChatGPT/Codex</dt>
        <dd>{connection || 'Consultando a conta…'}</dd>
        <dt>Conta</dt>
        <dd>{account || 'Conta ainda não identificada'}</dd>
        <dt>Autenticação</dt>
        <dd>{authenticated ? 'Autorizada neste dispositivo' : 'Não autorizada neste dispositivo'}</dd>
      </dl>
      <label>
        Modelo selecionado
        <select
          value={model}
          disabled={!models.length || busy}
          onChange={event => onModelChange(event.target.value)}
        >
          {!model && <option value="">Selecione um modelo</option>}
          {models.map(item => <option key={item.slug} value={item.slug}>{item.displayName}</option>)}
        </select>
      </label>
      <div className="ai-settings-actions">
        <button type="button" className="secondary" disabled={busy} onClick={onRefreshModels}>Atualizar modelos</button>
        <button type="button" onClick={onAuthenticate}>Gerenciar autenticação completa</button>
      </div>
    </section>}
  </div>;
}
