import { readSources, type ReadSource } from './toolCatalog';
import { useEffect, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { chatGptListModels, chatGptSession, type ChatGptModel } from '../../lib/chatgpt';
import { canPerform, type BusinessRole } from '../../lib/permissions';
import { chatError, useAiConversation } from './useAiConversation';
import ActionProposalPanel, { type ActionProposal } from './ActionProposalPanel';
import { createActionExecutor } from './actionExecutor';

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
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState('');
  const [proposalRevision, setProposalRevision] = useState(0);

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
        setProfileId(null);
        setModel('');
        setModels([]);
        setQuotaProbe(false);
        setConnection(chatError(reason));
      }
    },
    () => {
      setQuotaProbe(false);
      setConnection('Conectado');
    },
    () => setProposalRevision((value) => value + 1),
  );

  useEffect(() => {
    let live = true;
    async function discover() {
      setModels([]);
      setModel('');
      setProfileId(null);
      setQuotaProbe(false);
      setAccount('');
      setConnection('Consultando a conta…');
      try {
        const session = await chatGptSession(organizationId);
        if (!live) return;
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
    <section className="welcome-page" aria-label="Central de IA">
      <header className="page-intro">
        <h1>Central de IA</h1>
        <p role="status">{[connection, account].filter(Boolean).join(' · ')}</p>
        <div className="chatgpt-account-actions">
          <button type="button" onClick={onSettings}>
            Abrir Configurações
          </button>
          <button
            type="button"
            disabled={chat.busy}
            onClick={() => {
              chat.clearError();
              setAttempt((value) => value + 1);
            }}
          >
            Atualizar modelos
          </button>
          <label>
            Modelo
            <select
              value={model}
              disabled={!models.length || chat.busy}
              onChange={(event) => setModel(event.target.value)}
            >
              {!model && models.length > 0 && <option value="">Selecione um modelo</option>}
              {models.map((item) => (
                <option key={item.slug} value={item.slug}>
                  {item.displayName}
                </option>
              ))}
            </select>
          </label>
        </div>
      </header>
      <section aria-label="Conversas">
        <h2>Conversas</h2>
        <div className="chatgpt-account-actions">
          <label>
            Buscar conversas
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} />
          </label>
          {operate && (
            <button type="button" disabled={!enabled} onClick={() => void chat.manage('create')}>
              Nova conversa
            </button>
          )}
          <button type="button" disabled={chat.busy} onClick={() => void chat.refresh()}>
            Atualizar histórico
          </button>
        </div>
        <ul>
          {chat.threads
            .filter((item) => item.title.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
            .map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={chat.selected?.id === item.id}
                  disabled={chat.busy}
                  onClick={() => chat.select(item.id)}
                >
                  {item.title}
                </button>
              </li>
            ))}
        </ul>
      </section>
      {chat.selected && chat.writable && (
        <ThreadActions
          key={JSON.stringify([chat.selected.id, chat.selected.title])}
          initialTitle={chat.selected.title}
          chat={chat}
          enabled={enabled}
        />
      )}
      <section aria-label="Histórico">
        <h2>{chat.selected?.title ?? 'Mensagens'}</h2>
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
        {chat.unsavedAnalysis && (
          <article aria-label="Análise operacional pendente de salvamento">
            <strong>Análise operacional</strong>
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{chat.unsavedAnalysis}</p>
          </article>
        )}
        {chat.partial && (
          <article aria-label="Resposta em andamento">
            <strong>Análise em andamento</strong>
            <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{chat.partial}</p>
          </article>
        )}
        {chat.calls.length > 0 && <p>Solicitações de ferramenta · {chat.calls.join(', ')}</p>}
      </section>
      {chat.error && <p role="alert">{chat.error}</p>}
      {operate && (
        <ActionProposals
          client={client}
          organizationId={organizationId}
          userId={userId}
          revision={proposalRevision}
        />
      )}
      {chat.writable && (
        <Composer
          key={chat.selected?.id ?? ''}
          chat={chat}
          profileId={profileId}
          role={role}
          quotaProbe={quotaProbe}
          model={model}
          enabled={enabled}
        />
      )}
    </section>
  );
}

function ThreadActions({
  initialTitle,
  chat,
  enabled,
}: {
  initialTitle: string;
  chat: ReturnType<typeof useAiConversation>;
  enabled: boolean;
}) {
  const [title, setTitle] = useState(initialTitle);
  return (
    <div className="chatgpt-account-actions">
      <label>
        Título
        <input value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
      </label>
      <button
        type="button"
        disabled={!enabled || !title.trim()}
        onClick={() => void chat.manage('rename', title)}
      >
        Renomear
      </button>
      <button type="button" disabled={!enabled} onClick={() => void chat.manage('archive')}>
        Arquivar
      </button>
    </div>
  );
}

function Composer({
  quotaProbe,
  profileId,
  chat,
  model,
  role,
  enabled,
}: {
  chat: ReturnType<typeof useAiConversation>;
  role: BusinessRole;
  quotaProbe: boolean;
  profileId: string | null;
  model: string;
  enabled: boolean;
}) {
  const [draft, setDraft] = useState('');
  const [context, setContext] = useState('');
  const [sources, setSources] = useState<ReadSource[]>([]);
  const [actionsEnabled, setActionsEnabled] = useState(false);
  const saving = chat.retry?.completed !== undefined;
  const available = (Object.keys(readSources) as ReadSource[]).filter(source => canPerform(role, source, 'read'));
  async function submit(repeat: boolean, recover = false) {
    if (!(repeat && saving) && recover !== quotaProbe) return;
    if (await chat.send(profileId, model, draft, context, sources, actionsEnabled, repeat, recover)) {
      setDraft('');
      setContext('');
      setSources([]);
      setActionsEnabled(false);
    }
  }
  function quickAction(source: ReadSource, question: string) {
    setSources([source]);
    setDraft(question);
  }
  return (
    <form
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
      <fieldset disabled={chat.busy}>
        <legend>Fontes operacionais para esta mensagem</legend>
        {available.map(source => (
          <label key={source}>
            <input type="checkbox" checked={sources.includes(source)}
              onChange={event => {
                const checked = event.target.checked;
                setSources(current => checked ? [...current, source] : current.filter(item => item !== source));
              }} />
            {readSources[source]}
          </label>
        ))}
        <div className="chatgpt-account-actions">
          {available.includes('inventory') && (
            <button type="button" onClick={() => quickAction('inventory', 'Analise o estoque e os alertas de reposição.')}>
              Analisar estoque
            </button>
          )}
          {available.includes('orders') && (
            <button type="button" onClick={() => quickAction('orders', 'Resuma a situação dos pedidos recentes.')}>
              Revisar pedidos
            </button>
          )}
        </div>
      </fieldset>
      {canPerform(role, 'ai', 'operate') && (
        <label>
          <input
            type="checkbox"
            checked={actionsEnabled}
            disabled={chat.busy}
            onChange={(event) => setActionsEnabled(event.target.checked)}
          />
          Preparar ações controladas
        </label>
      )}
      {chat.retry && !saving && chat.retry.context === undefined && (
        <p>Reinsira o contexto operacional se a pergunta pendente depender dele.</p>
      )}
      <details>
        <summary>Adicionar contexto</summary>
        <label>
          Contexto operacional
          <textarea
            value={context}
            disabled={chat.busy}
            maxLength={100000}
            onChange={(e) => setContext(e.target.value)}
          />
        </label>
      </details>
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

function ActionProposals({ client, organizationId, userId, revision }: {
  client: SupabaseClient;
  organizationId: string;
  userId: string;
  revision: number;
}) {
  const [proposals, setProposals] = useState<ActionProposal[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState('');
  const [executor, setExecutor] = useState<Awaited<ReturnType<typeof createActionExecutor>> | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    void createActionExecutor(client, organizationId, userId, controller.signal)
      .then((value) => { if (live) setExecutor(value); })
      .catch(() => { if (live) setError('Não foi possível validar as permissões das propostas.'); });
    return () => {
      live = false;
      controller.abort();
    };
  }, [client, organizationId, userId]);

  useEffect(() => {
    let live = true;
    async function load() {
      const { data, error: problem } = await client
        .from('ai_action_proposals')
        .select('id,proposal_hash,status,reinforced,expires_at,tool,preview')
        .eq('organization_id', organizationId)
        .eq('actor_id', userId)
        .order('created_at', { ascending: false })
        .range(0, 49);
      if (!live) return;
      if (problem) setError('Não foi possível carregar as propostas.');
      else {
        setError('');
        setProposals((data ?? []) as ActionProposal[]);
      }
    }
    void load();
    const onFocus = () => void load();
    window.addEventListener('focus', onFocus);
    return () => {
      live = false;
      window.removeEventListener('focus', onFocus);
    };
  }, [client, organizationId, userId, revision, refresh]);

  return <>
    {error && <p role="alert">{error}</p>}
    <ActionProposalPanel
      proposals={proposals}
      execute={async (id, hash, reinforced) => {
        if (!executor) throw new Error('executor unavailable');
        return executor.execute(id, hash, reinforced);
      }}
      onChanged={() => setRefresh((value) => value + 1)}
    />
  </>;
}
