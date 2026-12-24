import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { chatGptListModels, chatGptSession, type ChatGptModel } from '../../lib/chatgpt';
import { canPerform, type BusinessRole } from '../../lib/permissions';
import { chatError, useAiConversation } from './useAiConversation';
import AiConversationSidebar from './AiConversationSidebar';
import Icon from '../../components/Icon';
import { addDay, localDay, zone } from '../orders/dispatchAgenda';
import { allReadSources } from './toolCatalog';
import AiChatSettings from './AiChatSettings';

export function erpCalendar(now: Date) {
  const today = localDay(now);
  return JSON.stringify({ fuso: zone, hoje: today, ontem: addDay(today, -1), amanha: addDay(today, 1) });
}

const clock = new Intl.DateTimeFormat('pt-BR', { timeZone: zone, hour: '2-digit', minute: '2-digit' });

function Bubble({ mine = false, content, time, pending }: {
  mine?: boolean; content: string; time?: string; pending?: boolean;
}) {
  return (
    <article className={mine ? 'ai-bubble is-mine' : 'ai-bubble is-assistant'}
      aria-label={pending ? 'Resposta em andamento' : mine ? 'Você' : 'AlgoD IA'}>
      <header>
        {!mine && <Icon name="ai" size={16} />}
        <strong>{mine ? 'Você' : 'AlgoD IA'}</strong>
        {time && <time dateTime={time}>{clock.format(new Date(time))}</time>}
      </header>
      <p>{content}</p>
    </article>
  );
}

type Props = {
  client: SupabaseClient;
  organizationId: string;
  userId: string;
  role: BusinessRole;
  onSettings: () => void;
};

export default function AiPage(props: Props) {
  if (!props.organizationId || !canPerform(props.role, 'ai', 'read')) return null;
  return <Workspace key={JSON.stringify([props.organizationId, props.userId, props.role])} {...props} />;
}

function Workspace({ client, organizationId, userId, role, onSettings }: Props) {
  const operate = canPerform(role, 'ai', 'operate');
  const [quotaProbe, setQuotaProbe] = useState(false);
  const [profileId, setProfileId] = useState<string | null>(null);
  const [models, setModels] = useState<ChatGptModel[]>([]);
  const [model, setModel] = useState('');
  const [account, setAccount] = useState('');
  const [connection, setConnection] = useState('');
  const [authenticated, setAuthenticated] = useState(false);
  const [attempt, setAttempt] = useState(0);

  const chat = useAiConversation(
    client,
    organizationId,
    userId,
    operate,
    (reason, rejectedModel) => {
      if (reason === 'modelUnavailable') {
        setModels((current) => current.filter((item) => item.slug !== rejectedModel));
        setModel('');
      } else if (
        typeof reason === 'string' &&
        ['limitReached', 'reconnectRequired', 'disconnected', 'profileChanged', 'planUsageDenied'].includes(
          reason,
        )
      ) {
        setAuthenticated(reason === 'limitReached' || reason === 'planUsageDenied');
        setProfileId(null);
        setModel('');
        setModels([]);
        setQuotaProbe(false);
        setConnection(chatError(reason));
      }
    },
    () => {
      setQuotaProbe(false);
      setAuthenticated(true);
      setConnection('Conectado');
    },
  );

  useEffect(() => {
    let live = true;
    async function discover() {
      setModels([]);
      setModel('');
      setProfileId(null);
      setQuotaProbe(false);
      setAccount('');
      setAuthenticated(false);
      setConnection('Consultando a conta…');
      try {
        const session = await chatGptSession(organizationId);
        if (!live) return;
        setAuthenticated(
          !!session.activeProfileId && ['connected', 'limitReached', 'planUsageDenied'].includes(session.status),
        );
        setAccount([session.email, session.workspace].filter(Boolean).join(' · '));
        const recoverLimit = session.status === 'limitReached' && attempt > 0 && operate;
        if (session.status !== 'connected' && !recoverLimit) throw session.status;
        if (!session.activeProfileId) throw 'reconnectRequired';
        if (!session.planUsageEnabled) throw 'planUsageDenied';
        const available = await chatGptListModels(organizationId, {
          expectedActiveProfileId: session.activeProfileId,
          recoverLimit,
        });
        if (!live) return;
        setQuotaProbe(recoverLimit);
        setConnection(
          recoverLimit
            ? chatError('limitReached')
            : available.length
              ? 'Conectado'
              : 'Nenhum modelo disponível nesta conta.',
        );
        setProfileId(session.activeProfileId);
        setModels(available);
        setModel(available[0]?.slug ?? '');
        const { data } = await client
          .from('ai_model_preferences')
          .select('preferred_model')
          .eq('organization_id', organizationId)
          .eq('user_id', userId)
          .maybeSingle();
        const preferred = available.find((item) => item.slug === data?.preferred_model);
        if (live && preferred)
          setModel((current) => (current === available[0]?.slug ? preferred.slug : current));
      } catch (error) {
        if (live) setConnection(chatError(error));
      }
    }
    void discover();
    return () => {
      live = false;
    };
  }, [client, organizationId, userId, attempt, operate]);

  const enabled = chat.ready && !chat.busy;
  const messages = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const [draft, setDraft] = useState('');
  const lastId = chat.rows.at(-1)?.id;
  useLayoutEffect(() => {
    const panel = messages.current;
    if (panel) panel.scrollTop = panel.scrollHeight;
  }, [chat.selected?.id, lastId, chat.partial, chat.streaming, chat.error, chat.unsavedAnalysis]);
  useEffect(() => { setDraft(''); }, [chat.selected?.id]);
  return (
    <section className="ai-page" aria-label="Central de IA">
      <div className="ai-workspace">
        <AiConversationSidebar
          conversations={chat.threads}
          selectedId={chat.selected?.id ?? null}
          busy={chat.busy}
          canCreate={operate && chat.ready}
          canManage={!!chat.selected && chat.writable}
          onCreate={() => void chat.manage('create')}
          onSelect={chat.select}
          onRename={(id, title) => chat.manage('rename', title, id)}
          onArchive={() => void chat.manage('archive')}
          onDelete={(id) => chat.manage('delete', '', id)}
        />
        <section className="ai-conversation-pane" aria-label="Conversa atual">
          <header className="ai-conversation-header">
            <div>
              <h1><Icon name="ai" size={17} /> AlgoD IA</h1>
              <h2>{chat.selected?.title ?? 'Nova conversa'}</h2>
            </div>
            <div className="ai-header-actions">
              <span className="ai-connection" data-ready={!!model} title={connection}>
                {models.find(item => item.slug === model)?.displayName ?? 'Verificar conexão'}
              </span>
              <button className="ai-settings-trigger" type="button" disabled={chat.busy}
                aria-label="Atualizar histórico" title="Atualizar histórico" onClick={() => void chat.refresh()}>
                <Icon name="sync" size={17} />
              </button>
              <AiChatSettings
                authenticated={authenticated}
                connection={connection}
                account={account}
                models={models}
                model={model}
                busy={chat.busy}
                onModelChange={setModel}
                onRefreshModels={() => {
                  chat.clearError();
                  setAttempt(value => value + 1);
                }}
                onAuthenticate={onSettings}
              />
            </div>
          </header>
          <div className="ai-messages" aria-label="Histórico" ref={messages} role="log">
            {chat.ready && !chat.rows.length && !chat.error && (
              <div className="ai-welcome">
                <Icon name="ai" size={40} />
                <h3>O que você quer consultar?</h3>
                {chat.writable && (
                  <div>
                    {['Quantos pedidos tive hoje?', 'O que preciso enviar hoje?', 'Quais produtos precisam de reposição?']
                      .map(question => (
                        <button type="button" className="secondary" key={question} disabled={!enabled}
                          onClick={() => { setDraft(question); input.current?.focus(); }}>
                          {question}<Icon name="arrow-right" size={15} />
                        </button>
                      ))}
                  </div>
                )}
              </div>
            )}
            {chat.rows.map(row => (
              <Bubble key={row.id} mine={row.role === 'user' && !row.device_reply}
                content={row.content} time={row.created_at} />
            ))}
            {chat.streaming && (
              <Bubble pending content={chat.partial || (chat.calls.length ? 'Consultando o ERP…' : 'Pensando…')} />
            )}
            {chat.unsavedAnalysis && !chat.streaming && <Bubble content={chat.unsavedAnalysis} />}
            {chat.error && <p role="alert">{chat.error}</p>}
          </div>
          {chat.writable && (
            <Composer
              input={input}
              draft={draft}
              setDraft={setDraft}
              chat={chat}
              profileId={profileId}
              quotaProbe={quotaProbe}
              model={model}
              enabled={enabled}
            />
          )}
        </section>
      </div>
    </section>
  );
}

function Composer({
  input, draft, setDraft,
  quotaProbe,
  profileId,
  chat,
  model,
  enabled,
}: {
  input: React.RefObject<HTMLTextAreaElement | null>;
  draft: string;
  setDraft: (text: string) => void;
  chat: ReturnType<typeof useAiConversation>;
  quotaProbe: boolean;
  profileId: string | null;
  model: string;
  enabled: boolean;
}) {
  const saving = chat.retry?.completed !== undefined;
  const canSend = !saving && !quotaProbe && enabled && !!model && !!draft.trim();
  useLayoutEffect(() => {
    if (!input.current) return;
    input.current.style.height = 'auto';
    input.current.style.height = input.current.scrollHeight + 'px';
  }, [draft, input]);
  async function submit(repeat: boolean, recover = false) {
    if (!(repeat && saving) && recover !== quotaProbe) return;
    if (await chat.send(profileId, model, draft, erpCalendar(new Date()), allReadSources, false, repeat, recover)) {
      setDraft('');
    }
  }
  return (
    <form
      className="ai-composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) void submit(false);
      }}
    >
      <div className="ai-input">
        <textarea
          ref={input}
          aria-label="Mensagem"
          placeholder="Pergunte sobre seu ERP…"
          rows={1}
          value={draft}
          readOnly={chat.busy}
          maxLength={100000}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (canSend) void submit(false);
            }
          }}
        />
        <button type="submit" disabled={!canSend} aria-label="Enviar" title="Enviar (Enter)">
          <Icon name="send" size={19} />
        </button>
      </div>
      <div className="ai-composer-footer">
        <small>Enter para enviar · Shift + Enter para pular linha</small>
        {quotaProbe && !saving && (
          <button
            type="button"
            disabled={!enabled || !model || (!chat.retry && !draft.trim())}
            onClick={() => void submit(!!chat.retry, true)}
          >
            {chat.retry ? 'Reavaliar cota com a pergunta pendente' : 'Reavaliar cota com esta pergunta'}
          </button>
        )}
        {chat.streaming && (
          <button type="button" onClick={chat.cancel}>
            Cancelar
          </button>
        )}
        {chat.retry && (
          <button type="button" disabled={!enabled || (!saving && (quotaProbe || !model))} onClick={() => void submit(true)}>
            {saving ? 'Salvar resposta' : 'Tentar novamente'}
          </button>
        )}
      </div>
    </form>
  );
}
