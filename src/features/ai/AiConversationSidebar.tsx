import Icon from '../../components/Icon';
import { useEffect, useId, useRef, useState } from 'react';

type Conversation = { id: string; title: string };
const focusable = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const narrowWidth = 800;
const isolation = new WeakMap<HTMLElement, {
  owners: number;
  inert: boolean;
  hidden: string | null;
}>();

function trapFocus(event: React.KeyboardEvent<HTMLElement>, container: HTMLElement | null) {
  if (event.key !== 'Tab') return;
  const elements = [...(container?.querySelectorAll<HTMLElement>(focusable) ?? [])];
  if (!elements.length) return;
  const first = elements[0];
  const last = elements[elements.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function isolateOutside(node: HTMLElement | null) {
  const isolated: HTMLElement[] = [];
  let current = node;
  while (current?.parentElement) {
    const parent = current.parentElement;
    for (const element of parent.children) {
      if (element === current || !(element instanceof HTMLElement)) continue;
      const state = isolation.get(element) ?? {
        owners: 0,
        inert: element.hasAttribute('inert'),
        hidden: element.getAttribute('aria-hidden'),
      };
      state.owners += 1;
      isolation.set(element, state);
      isolated.push(element);
      element.setAttribute('inert', '');
      element.setAttribute('aria-hidden', 'true');
    }
    if (parent === document.body) break;
    current = parent;
  }
  return () => isolated.forEach((element) => {
    const state = isolation.get(element);
    if (!state) return;
    state.owners -= 1;
    if (state.owners > 0) return;
    if (!state.inert) element.removeAttribute('inert');
    if (state.hidden === null) element.removeAttribute('aria-hidden');
    else element.setAttribute('aria-hidden', state.hidden);
    isolation.delete(element);
  });
}

type Props = {
  conversations: Conversation[];
  selectedId: string | null;
  busy: boolean;
  canCreate: boolean;
  canManage: boolean;
  onCreate: () => void;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void | Promise<void>;
  onArchive: () => void;
  onDelete: (id: string) => void | Promise<void>;
};

export default function AiConversationSidebar({
  conversations,
  selectedId,
  busy,
  canCreate,
  canManage,
  onCreate,
  onSelect,
  onRename,
  onArchive,
  onDelete,
}: Props) {
  const sidebarId = useId();
  const renameTitleId = useId();
  const deleteTitleId = useId();
  const [open, setOpen] = useState(false);
  const [narrow, setNarrow] = useState(() => window.matchMedia?.(`(max-width: ${narrowWidth}px)`).matches
    ?? window.innerWidth <= narrowWidth);
  const [query, setQuery] = useState('');
  const [rename, setRename] = useState<Conversation | null>(null);
  const [title, setTitle] = useState('');
  const [deleting, setDeleting] = useState<Conversation | null>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const dialogRef = useRef<HTMLElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const deleteCancelRef = useRef<HTMLButtonElement>(null);
  const modalTriggerRef = useRef<HTMLElement | null>(null);
  const drawerRestoreRef = useRef<'toggle' | 'sidebar'>('toggle');
  const modalOpen = !!rename || !!deleting;
  const filtered = conversations.filter((item) =>
    item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );

  useEffect(() => {
    const query = window.matchMedia?.(`(max-width: ${narrowWidth}px)`);
    const apply = (matches: boolean) => {
      setNarrow(matches);
      if (!matches) {
        drawerRestoreRef.current = 'sidebar';
        setOpen(false);
      }
    };
    const onResize = () => apply(window.innerWidth <= narrowWidth);
    const onChange = (event: MediaQueryListEvent) => apply(event.matches);
    query?.addEventListener('change', onChange);
    window.addEventListener('resize', onResize);
    apply(query?.matches ?? window.innerWidth <= narrowWidth);
    return () => {
      query?.removeEventListener('change', onChange);
      window.removeEventListener('resize', onResize);
    };
  }, []);

  useEffect(() => {
    if (!open || !narrow) return;
    const sidebar = sidebarRef.current;
    const restoreIsolation = isolateOutside(sidebar);
    sidebar?.querySelector<HTMLElement>(focusable)?.focus();
    return () => {
      restoreIsolation();
      if (dialogRef.current) return;
      const target = drawerRestoreRef.current === 'sidebar'
        ? sidebarRef.current?.querySelector<HTMLElement>('[aria-current="true"]:not(:disabled)')
          ?? sidebarRef.current?.querySelector<HTMLElement>(focusable)
        : toggleRef.current;
      target?.focus();
    };
  }, [narrow, open]);

  useEffect(() => {
    if (!modalOpen) return;
    const dialog = dialogRef.current;
    const restoreIsolation = isolateOutside(dialog);
    (rename ? renameInputRef.current : deleteCancelRef.current)?.focus();
    return restoreIsolation;
  }, [modalOpen]);

  useEffect(() => {
    const trigger = modalTriggerRef.current;
    if (modalOpen || !trigger) return;
    const fallback = sidebarRef.current?.querySelector<HTMLElement>('[aria-current="true"]:not(:disabled)')
      ?? sidebarRef.current?.querySelector<HTMLElement>(focusable);
    const target = trigger.isConnected && trigger.matches(focusable) ? trigger : fallback;
    if (!target) return;
    target.focus();
    if (document.activeElement === target) modalTriggerRef.current = null;
  }, [busy, conversations, modalOpen, selectedId]);

  function closeDrawer() {
    drawerRestoreRef.current = 'toggle';
    setOpen(false);
  }

  function closeModal() {
    setRename(null);
    setDeleting(null);
  }

  async function submitRename() {
    if (!rename) return;
    await onRename(rename.id, title);
    closeModal();
  }

  async function submitDelete() {
    if (!deleting) return;
    await onDelete(deleting.id);
    closeModal();
  }

  function trapModalFocus(event: React.KeyboardEvent<HTMLElement>) {
    if (event.key === 'Escape') {
      event.preventDefault();
      closeModal();
      return;
    }
    trapFocus(event, dialogRef.current);
  }

  return (
    <>
      <button
        ref={toggleRef}
        type="button"
        className="ai-history-toggle"
        aria-label={open ? 'Fechar histórico de conversas' : 'Abrir histórico de conversas'}
        aria-controls={sidebarId}
        aria-expanded={open && narrow}
        onClick={() => {
          drawerRestoreRef.current = 'toggle';
          setOpen((value) => !value);
        }}
      >
        <Icon name="menu" size={16} />
      </button>
      <aside
        ref={sidebarRef}
        id={sidebarId}
        className="ai-conversation-sidebar"
        aria-label="Histórico de conversas"
        data-open={open && narrow}
        onKeyDown={(event) => {
          if (open && event.key === 'Escape') {
            event.preventDefault();
            closeDrawer();
            return;
          }
          if (open) trapFocus(event, sidebarRef.current);
        }}
      >
        <div className="ai-sidebar-actions">
          {canCreate && (
            <button type="button" disabled={busy} onClick={onCreate}>
              <Icon name="plus" size={18} /> Novo chat
            </button>
          )}
          <label>
            <Icon name="search" size={16} />
            <input
              type="search"
              placeholder="Buscar conversas"
              aria-label="Buscar conversas"
              value={query}
              disabled={busy}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        </div>
        <strong className="ai-history-heading">Conversas</strong>
        {conversations.length === 0 ? (
          <p className="ai-sidebar-empty">Nenhuma conversa ainda.</p>
        ) : filtered.length === 0 ? (
          <p className="ai-sidebar-empty">Nenhuma conversa encontrada.</p>
        ) : (
          <ul className="ai-conversation-list">
            {filtered.map((conversation) => {
              const active = conversation.id === selectedId;
              return (
                <li key={conversation.id} className={active ? 'is-active' : undefined}>
                  <button
                    type="button"
                    className="ai-conversation-select"
                    aria-current={active ? 'true' : undefined}
                    disabled={busy}
                    onClick={() => {
                      onSelect(conversation.id);
                      if (open && narrow) closeDrawer();
                    }}
                  >
                    <span>{conversation.title}</span>
                  </button>
                  {active && canManage && (
                    <div className="ai-conversation-actions">
                      <button
                        type="button"
                        aria-label={`Renomear ${conversation.title}`}
                        disabled={busy}
                        onClick={(event) => {
                          modalTriggerRef.current = event.currentTarget;
                          setRename(conversation);
                          setTitle(conversation.title);
                        }}
                      >
                        <Icon name="edit" size={16} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Arquivar ${conversation.title}`}
                        disabled={busy}
                        onClick={onArchive}
                      >
                        <Icon name="archive" size={16} />
                      </button>
                      <button
                        type="button"
                        aria-label={`Excluir ${conversation.title}`}
                        disabled={busy}
                        onClick={(event) => {
                          modalTriggerRef.current = event.currentTarget;
                          setDeleting(conversation);
                        }}
                      >
                        <Icon name="trash" size={16} />
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </aside>
      {rename && (
        <div className="dialog-backdrop" role="presentation">
          <section ref={dialogRef} className="dialog" role="dialog" aria-modal="true"
            aria-labelledby={renameTitleId} onKeyDown={trapModalFocus}>
            <div className="dialog-heading">
              <h2 id={renameTitleId}>Renomear conversa</h2>
            </div>
            <label>
              Novo título da conversa
              <input ref={renameInputRef} value={title} maxLength={200}
                onChange={(event) => setTitle(event.target.value)} />
            </label>
            <div className="chatgpt-account-actions">
              <button type="button" onClick={closeModal}>Cancelar</button>
              <button
                type="button"
                disabled={busy || !title.trim()}
                onClick={() => void submitRename()}
              >
                Salvar título
              </button>
            </div>
          </section>
        </div>
      )}
      {deleting && (
        <div className="dialog-backdrop" role="presentation">
          <section ref={dialogRef} className="dialog" role="dialog" aria-modal="true"
            aria-labelledby={deleteTitleId} onKeyDown={trapModalFocus}>
            <div className="dialog-heading">
              <h2 id={deleteTitleId}>Excluir conversa</h2>
            </div>
            <p>Você excluirá permanentemente “{deleting.title}”. Esta ação não pode ser desfeita.</p>
            <div className="chatgpt-account-actions">
              <button ref={deleteCancelRef} type="button" onClick={closeModal}>
                Cancelar
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void submitDelete()}
              >
                Excluir permanentemente
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}
