import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { chatGptListModels, chatGptSession, type ChatGptModel } from '../../lib/chatgpt';
import { canPerform, type BusinessRole } from '../../lib/permissions';
import { chatError, useAiConversation } from './useAiConversation';
import AiConversationSidebar from './AiConversationSidebar';
import AiChatSettings from './AiChatSettings';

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
              <h1>Central de IA</h1>
              <h2>{chat.selected?.title ?? 'Nova conversa'}</h2>
            </div>
            <div className="ai-header-actions">
              <button type="button" disabled={chat.busy} onClick={() => void chat.refresh()}>
                Atualizar histórico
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
          <div className="ai-messages" aria-label="Histórico">
            {chat.rows.map((row) => (
              <article key={row.id}>
                <strong>
                  {row.device_reply
                    ? 'Resposta do dispositivo'
                    : row.role === 'assistant'
                      ? 'Assistente'
                      : 'Usuário'}
                </strong>
                <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{row.content}</p>
              </article>
            ))}
            {chat.partial && (
              <article aria-label="Resposta em andamento">
                <strong>Resposta em andamento</strong>
                <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{chat.partial}</p>
              </article>
            )}
            {chat.error && <p role="alert">{chat.error}</p>}
          </div>
          {chat.writable && (
            <Composer
              key={chat.selected?.id ?? ''}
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
  quotaProbe,
  profileId,
  chat,
  model,
  enabled,
}: {
  chat: ReturnType<typeof useAiConversation>;
  quotaProbe: boolean;
  profileId: string | null;
  model: string;
  enabled: boolean;
}) {
  const [draft, setDraft] = useState('');
  const saving = chat.retry?.completed !== undefined;
  async function submit(repeat: boolean, recover = false) {
    if (!(repeat && saving) && recover !== quotaProbe) return;
    if (await chat.send(profileId, model, draft, '', [], false, repeat, recover)) {
      setDraft('');
    }
  }
  return (
    <form
      className="ai-composer"
      onSubmit={(event) => {
        event.preventDefault();
        if (!saving) void submit(false);
      }}
    >
      <label>
        Mensagem
        <textarea
          value={draft}
          disabled={chat.busy}
          maxLength={100000}
          onChange={(e) => setDraft(e.target.value)}
        />
      </label>
      <div className="chatgpt-account-actions">
        <button type="submit" disabled={saving || quotaProbe || !enabled || !model || !draft.trim()}>
          Enviar
        </button>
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
