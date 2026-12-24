import { useCallback, useEffect, useRef, useState } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { chatGptCancel, chatGptRespond, type ChatAttachment, type ChatMessage, type ResponseRequest } from '../../lib/chatgpt';
import { MAX_TOOL_CALLS, type ReadSource } from './toolCatalog';
import { createReadToolGateway, sanitizeToolArguments, sanitizeToolText } from './toolGateway';
import { createActionExecutor } from './actionExecutor';
import { fetchAllPages } from '../../lib/fetchAllPages';
import credentialPattern from './credential-pattern.txt?raw';

const credential = new RegExp(credentialPattern.trim(), 'i');
const bytes = (value: string) => new TextEncoder().encode(value).length;
function check(value: string, limit = 100_000) {
  if (!value.trim() || bytes(value) > limit) throw 'invalidRequest';
  if (credential.test(value)) throw 'unsafeContent';
}

type Thread = { id: string; title: string; created_by: string; shared: boolean };
type Row = ChatMessage & { id: string; device_reply: boolean; created_at?: string };
type Retry = { thread: string; question: string; context?: string; completed?: string };
type LocalReply = { thread: string; question: string; id?: string; content: string; modules: string[] };
const retryKey = ({ thread, question }: Pick<Retry, 'thread' | 'question'>) => `${thread}:${question}`;
const threadsProjection = 'id,title,created_by,shared';
const attachmentMarker = '\n\n📎 ';
const localAnalysisMarker = 'Consulta concluída. Resultado operacional disponível apenas na sessão que fez a consulta.';
export const chatErrors: Record<string, string> = {
  missingAttachment: 'Os anexos ficam nesta sessão. Anexe os arquivos novamente e envie uma nova mensagem.',
  networkOffline: 'Sem conexão com o serviço. Verifique a rede e tente novamente.',
  profileChanged: 'A conta ativa mudou. Atualize os modelos antes de continuar.',
  unsafeContent: 'Remova as credenciais antes de continuar.',
  invalidRequest: 'Revise o tamanho, o conteúdo e os recursos solicitados.',
  modelUnavailable: 'Modelo indisponível. Atualize os modelos ou escolha outro.',
  planUsageDenied: 'Uso do plano não autorizado.',
  reconnectRequired: 'Reconexão necessária. Abra as Configurações.',
  disconnected: 'Não conectado. Autorize a conta nas Configurações.',
  connecting: 'Conectando à conta ChatGPT.',
  limitReached: 'Limite atingido. Tente novamente quando houver cota.',
  cancelled: 'Resposta cancelada.',
  permissionDenied: 'Seu papel atual não permite esta ação.',
  unauthenticated: 'Entre novamente no aplicativo.',
  busy: 'Outra operação está em andamento.',
  temporary: 'Falha temporária ao consultar o ChatGPT.',
  stale: 'A conversa mudou em outro dispositivo. Confira o histórico atualizado.',
};
export function chatError(error: unknown) {
  if (typeof error === 'object' && error && 'code' in error && error.code === '40001')
    return chatErrors.stale;
  return (
    (typeof error === 'string' && Object.hasOwn(chatErrors, error) && chatErrors[error]) ||
    'Não foi possível concluir a operação. Atualize o histórico e tente novamente.'
  );
}

function promptHistory(rows: Row[]) {
  const messages: ChatMessage[] = [];
  let size = 0;
  for (const row of rows.slice(-100).reverse()) {
    // Local transcripts have user provenance even if their display label is a reply.
    const content = row.device_reply
      ? JSON.stringify({ resposta_anterior_nao_confiavel: row.content })
      : row.content;
    const length = bytes(content);
    if (size + length > 400_000 || length > 100_000) break;
    check(content);
    messages.unshift({ role: row.device_reply ? 'user' : row.role, content });
    size += length;
  }
  return messages;
}

export function useAiConversation(
  client: SupabaseClient,
  org: string,
  user: string,
  operate: boolean,
  onInferenceError: (problem: unknown, model: string) => void,
  onQuotaRecovered: () => void,
  onProposalCreated: () => void = () => {},
) {
  const [threads, setThreads] = useState<Thread[]>([]);
  const [selected, setSelected] = useState<Thread | null>(null);
  const [rows, setRows] = useState<Row[]>([]);
  // Retain a bounded set of previews/retries locally. Only the question and file names are synced.
  const [localFiles, setLocalFiles] = useState(new Map<string, ChatAttachment[]>());
  // Keep operational answers only in this workspace. Never put their contents into shared history.
  const [localReplies, setLocalReplies] = useState<LocalReply[]>([]);
  const [authorized, setAuthorized] = useState(false);
  const localReplyAccess = useRef<(() => Promise<void>) | null>(null);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [partial, setPartial] = useState('');
  const [calls, setCalls] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState<Retry | null>(null);
  const retryMemory = useRef(new Map<string, Retry>());
  const selection = useRef<string | null>(null);
  const mounted = useRef(false);
  const revision = useRef(0);
  const locked = useRef(false);
  const flight = useRef<{ id?: string; controller: AbortController } | null>(null);
  const readRows = useCallback(
    (id: string) =>
      fetchAllPages<Row>((from, to) =>
        client
          .from('ai_messages')
          .select('id,role,content,device_reply,created_at')
          .eq('organization_id', org)
          .eq('conversation_id', id)
          .order('created_at')
          .order('id')
          .range(from, to),
      ),
    [client, org],
  );

  const refresh = useCallback(
    async (id = selection.current) => {
      if (locked.current) return;
      const version = ++revision.current;
      const checkLocalReply = localReplyAccess.current;
      if (checkLocalReply) {
        try {
          await checkLocalReply();
          if (mounted.current && localReplyAccess.current === checkLocalReply)
            setAuthorized(true);
        } catch (problem) {
          if (mounted.current && localReplyAccess.current === checkLocalReply) {
            setAuthorized(false);
            if (problem === 'permissionDenied' || problem === 'unauthenticated') {
              localReplyAccess.current = null;
              setLocalReplies([]);
            }
          }
        }
      }
      if (!mounted.current || version !== revision.current) return;
      try {
        const list = await fetchAllPages<Thread>((from, to) =>
          client
            .from('ai_conversations')
            .select(threadsProjection)
            .eq('organization_id', org)
            .eq('archived', false)
            .order('created_at', { ascending: false })
            .order('id')
            .range(from, to),
        );
        const thread = list.find((item) => item.id === id) ?? list[0] ?? null;
        const history = thread ? await readRows(thread.id) : [];
        if (!mounted.current || version !== revision.current) return;
        if (thread?.id !== selection.current) {
          setCalls([]);
          setPartial('');
        }
        selection.current = thread?.id ?? null;
        setThreads(list);
        setSelected(thread);
        setRows(history);
        setReady(true);
        const last = history.at(-1);
        setLocalReplies(replies => replies.map(reply => {
          if (reply.id || reply.thread !== thread?.id) return reply;
          const questionIndex = history.findIndex(row => row.id === reply.question);
          const next = questionIndex >= 0 ? history[questionIndex + 1] : undefined;
          return next?.device_reply && next.content === localAnalysisMarker ? { ...reply, id: next.id } : reply;
        }));
        if (!thread || last?.role !== 'user' || last.device_reply) setRetry(null);
        else setRetry(retryMemory.current.get(retryKey({ thread: thread.id, question: last.id })) ??
          { thread: thread.id, question: last.id });
      } catch (problem) {
        if (mounted.current && version === revision.current) {
          setThreads([]);
          setSelected(null);
          setRows([]);
          setReady(false);
          setError(chatError(problem));
        }
      }
    },
    [client, org, readRows],
  );

  useEffect(() => {
    mounted.current = true;
    const reload = () => {
      void refresh();
    };
    reload();
    window.addEventListener('focus', reload);
    return () => {
      mounted.current = false;
      revision.current++;
      window.removeEventListener('focus', reload);
      const current = flight.current;
      current?.controller.abort();
      if (current?.id) void chatGptCancel(current.id).catch(() => {});
    };
  }, [refresh]);

  const writable = operate && (!selected || (!selected.shared && selected.created_by === user));
  function start() {
    if (locked.current || !ready || !operate) return false;
    locked.current = true;
    revision.current++;
    setBusy(true);
    setError('');
    return true;
  }
  function finish() {
    locked.current = false;
    if (mounted.current) {
      setBusy(false);
      setStreaming(false);
    }
  }
  async function create(title: string) {
    const { data, error } = await client
      .from('ai_conversations')
      .insert({ organization_id: org, title })
      .select(threadsProjection)
      .single();
    if (error || !data) throw error;
    return data as Thread;
  }
  async function manage(action: 'create' | 'rename' | 'archive' | 'delete', title = '', expectedId?: string) {
    const captured = action === 'rename' || action === 'delete';
    const target = captured ? threads.find(thread => thread.id === expectedId) : selected;
    const targetWritable = target && operate && !target.shared && target.created_by === user;
    if ((action !== 'create' && !targetWritable) || !start()) return;
    let id = selection.current;
    let deleted = false;
    try {
      if (action === 'create') id = (await create('Conversa sem título')).id;
      else if (target) {
        if (action === 'rename') check(title.trim(), 200);
        if (action === 'delete') {
          const { data, error } = await client.rpc('ai_delete_conversation', {
            org,
            conversation: target.id,
          });
          if (error || data !== true) throw error ?? 'permissionDenied';
          deleted = true;
        } else {
          const { error } = await client
            .from('ai_conversations')
            .update(action === 'archive' ? { archived: true } : { title: title.trim() })
            .eq('organization_id', org)
            .eq('id', target.id)
            .select('id')
            .single();
          if (error) throw error;
          if (action === 'archive') id = null;
        }
      }
    } catch (problem) {
      if (mounted.current) setError(chatError(problem));
    } finally {
      finish();
      if (mounted.current && (action !== 'delete' || deleted)) await refresh(id);
    }
  }

  async function append(thread: string, previous: string | null, sender: 'user' | 'device', body: string) {
    check(body);
    const { data, error } = await client.rpc('ai_append_message', {
      org,
      conversation: thread,
      previous,
      sender,
      body,
    });
    if (error || typeof data !== 'string') throw error;
    return data;
  }

  async function send(
    expectedActiveProfileId: string | null,
    model: string,
    draft: string,
    context: string,
    chosenSources: readonly ReadSource[],
    actionsEnabled: boolean,
    repeat = false,
    retryAfterLimit = false,
    attachments: ChatAttachment[] = [],
  ) {
    let pending = repeat ? retry : null;
    if ((!pending?.completed && (!expectedActiveProfileId || !model)) ||
      !writable || (repeat && !pending) || !start()) return false;
    const sources = [...chosenSources];
    let thread = selected;
    const active = () => mounted.current && !flight.current?.controller.signal.aborted;
    setPartial('');
    setCalls([]);
    setRetry(null);
    try {
      const question = draft.trim() || (attachments.length ? 'Analise os anexos.' : '');
      const content = attachments.length
        ? question + attachmentMarker + attachments.map(file => file.name).join(' · ')
        : question;
      const operationalContext = pending?.context ?? context.trim();
      if (!pending) check(content);
      if (pending?.completed === undefined && operationalContext) check(operationalContext);
      thread ??= await create('Conversa sem título');
      if (!active()) return false;
      selection.current = thread.id;
      setSelected(thread);
      let history = rows;
      if (!pending) {
        const id = await append(thread.id, history.at(-1)?.id ?? null, 'user', content);
        if (!active()) return false;
        history = [...history, { id, role: 'user', content, device_reply: false }];
        if (attachments.length) {
          const recent = new Map([[id, attachments]]);
          let budget = 20_000_000 - attachments.reduce((sum, file) => sum + file.data.length, 0);
          for (const [key, files] of localFiles) {
            budget -= files.reduce((sum, file) => sum + file.data.length, 0);
            if (budget < 0 || recent.size >= 20) break;
            recent.set(key, files);
          }
          setLocalFiles(recent);
        }
        pending = { thread: thread.id, question: id, context: operationalContext };
        setRows(history);
      } else {
        const { data, error } = await client
          .from('ai_conversations')
          .select('id')
          .eq('organization_id', org)
          .eq('id', pending.thread)
          .eq('created_by', user)
          .eq('archived', false)
          .eq('shared', false)
          .maybeSingle();
        if (error) throw error;
        if (!data || thread.id !== pending.thread) throw 'stale';
        history = await readRows(thread.id);
        if (!active()) return false;
        if (history.at(-1)?.id !== pending.question) throw 'stale';
      }

      pending = { ...pending, context: operationalContext };
      if (pending.completed === undefined) {
        if (!expectedActiveProfileId || !model) throw 'invalidRequest';
        const files = repeat ? localFiles.get(pending.question) ?? [] : attachments;
        if (repeat && !files.length && history.at(-1)?.content.includes(attachmentMarker)) throw 'missingAttachment';
        const current: NonNullable<typeof flight.current> = { controller: new AbortController() };
        const signal = current.controller.signal;
        flight.current = current;
        setStreaming(true);
        const gateway = await createReadToolGateway(client, org, user, signal, sources);
        const actions = actionsEnabled ? await createActionExecutor(client, org, user, signal) : null;
        const tools = [...gateway.tools, ...(actions?.tools ?? [])];
        const base = {
          expectedUserId: user,
          expectedActiveProfileId,
          model,
          messages: promptHistory(history),
          ...(files.length && { attachments: files }),
          operationalContext: operationalContext || undefined,
        };
        async function respond(request: ResponseRequest) {
          if (!active()) throw 'cancelled';
          const id = crypto.randomUUID();
          current.id = id;
          try {
            return await chatGptRespond(org, id, request, (event) => {
              if (!active() || current.id !== id || request.continuation) return;
              if (event.type === 'text') setPartial((value) => value + event.delta);
              else setCalls((value) => [...value, [event.namespace, event.name].filter(Boolean).join('.')]);
            });
          } finally {
            current.id = undefined;
          }
        }

        const answer = await respond({
          ...base,
          ...(retryAfterLimit && { retryAfterLimit }),
          ...(tools.length && { tools }),
        });
        if (!active()) throw 'cancelled';
        if (typeof answer === 'string' || !tools.length) {
          pending.completed = (typeof answer === 'string' && answer) ||
            'O modelo solicitou uma ferramenta. Nenhuma ação foi executada.';
        } else {
          const calls = answer.items.filter(item => item.type === 'function_call');
          if (!calls.length || calls.length > MAX_TOOL_CALLS ||
            new Set(calls.map(call => call.callId)).size !== calls.length) throw 'invalidRequest';
          setPartial('');
          let proposalCreated = false;
          const outputs = await Promise.all(calls.map(async (call) => {
            const action = call.name.startsWith('propose_');
            const output = action && actions && call.namespace === undefined
              ? await actions.prepare(call.name, call.arguments, model, pending!.thread)
              : await gateway.execute(call.name, call.arguments, call.namespace);
            if (output.status === 'proposed') proposalCreated = true;
            return { callId: call.callId, output };
          }));
          if (proposalCreated && active()) onProposalCreated();
          const status = new Map(outputs.map(item => [item.callId, item.output.status]));
          const items = answer.items.map(item => {
            if (item.type === 'function_call') return {
              ...item, arguments: status.get(item.callId) === 'ok' ? sanitizeToolArguments(item.arguments) : {},
            };
            if (item.type === 'message') return {
              ...item, content: item.content.map(part => part.type === 'output_text'
                ? { ...part, text: sanitizeToolText(part.text) || '[conteúdo removido]' }
                : { ...part, refusal: sanitizeToolText(part.refusal) || '[conteúdo removido]' }),
            };
            return item;
          });
          await gateway.revalidate();
          if (actions) await actions.revalidate();
          // The synthesis request exposes no tools. Results therefore cannot trigger more reads.
          const synthesis = await respond({ ...base, continuation: { items, outputs } });
          if (typeof synthesis !== 'string') throw 'invalidRequest';
          check(synthesis);
          await gateway.revalidate();
          if (actions) await actions.revalidate();
          if (!active()) throw 'cancelled';
          const previous = localReplies.slice(-49);
          const modules = previous.flatMap(reply => reply.modules);
          localReplyAccess.current = async () => {
            await gateway.revalidate(modules);
            if (actions) await actions.revalidate();
          };
          setLocalReplies([...previous, {
            thread: thread.id, question: pending.question, content: synthesis, modules: [...gateway.used],
          }]);
          pending.completed = localAnalysisMarker;
        }
        if (retryAfterLimit) onQuotaRecovered();
      }
      flight.current = null;
      setStreaming(false);
      if (pending.completed.trim()) {
        const question = pending.question;
        const id = await append(thread.id, question, 'device', pending.completed);
        retryMemory.current.delete(retryKey(pending));
        if (mounted.current && pending.completed === localAnalysisMarker) {
          setLocalReplies(replies => replies.map(reply => reply.question === question ? { ...reply, id } : reply));
        }
      }
      return true;
    } catch (problem) {
      if (mounted.current) {
        if (flight.current) onInferenceError(problem, model);
        setError(chatError(problem));
        if (pending && problem !== 'unsafeContent' && problem !== 'invalidRequest') {
          retryMemory.current.set(retryKey(pending), pending);
          setRetry(pending);
        }
      }
      return false;
    } finally {
      flight.current?.controller.abort();
      flight.current = null;
      finish();
      if (mounted.current) {
        setPartial('');
        await refresh(thread?.id);
      }
    }
  }
  function cancel() {
    const current = flight.current;
    if (!current || current.controller.signal.aborted) return;
    current.controller.abort();
    if (current.id) void chatGptCancel(current.id).catch(() => {
      if (mounted.current) setError('Falha ao interromper a conexão.');
    });
  }
  function select(id: string) {
    if (locked.current) return;
    setReady(false);
    setRows([]);
    setSelected(null);
    setPartial('');
    setCalls([]);
    setError('');
    setRetry(null);
    void refresh(id);
  }
  const visible = authorized ? localReplies.filter(reply => reply.thread === selected?.id) : [];
  const answers = new Map(visible.map(reply => [reply.id, reply.content]));
  return {
    threads,
    selected,
    localFiles,
    rows: rows.map(row => answers.has(row.id) ? { ...row, content: answers.get(row.id)! } : row),
    unsavedAnalysis: visible.find(reply => !reply.id && reply.question === rows.at(-1)?.id)?.content ?? null,
    ready,
    busy,
    streaming,
    partial,
    calls,
    error,
    retry,
    writable,
    clearError: () => setError(''),
    send,
    manage,
    refresh,
    select,
    cancel,
  };
}
