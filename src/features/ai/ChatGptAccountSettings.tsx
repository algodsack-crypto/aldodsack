import { useEffect, useState, type MouseEvent } from 'react';
import type { SupabaseClient } from '@supabase/supabase-js';
import { isTauri } from '@tauri-apps/api/core';
import { openUrl } from '@tauri-apps/plugin-opener';
import {
  chatGptDisconnect, chatGptListModels, chatGptSession, chatGptSignIn,
  type ChatGptModel, type ChatGptSessionSummary, type ChatGptStatus,
} from '../../lib/chatgpt';
import { canPerform, type BusinessRole } from '../../lib/permissions';

const usageUrl = 'https://chatgpt.com/codex/settings/usage';
const statusLabels: Record<ChatGptStatus, string> = {
  disconnected: 'Não conectado',
  connecting: 'Conectando',
  connected: 'Conectado',
  planUsageDenied: 'Uso do plano não autorizado',
  reconnectRequired: 'Reconexão necessária',
  limitReached: 'Limite atingido',
};
const statusDetails: Partial<Record<ChatGptStatus, string>> = {
  disconnected: 'Autorize a conta neste dispositivo para usar a cota do plano ChatGPT/Codex.',
  connecting: 'Conclua a autorização no navegador. O aplicativo receberá o retorno automaticamente.',
  planUsageDenied: 'O uso da cota depende da elegibilidade da conta e da autorização no ChatGPT. Reconecte para revisar o consentimento.',
  reconnectRequired: 'Autorize a conta novamente no navegador para retomar o acesso.',
  limitReached: 'Consulte os limites da conta em Gerenciar uso e tente novamente quando houver cota.',
};

function authMessage(error: unknown, fallback: string) {
  const status = sessionErrorStatus(error);
  if (status) return `${statusLabels[status]}. ${statusDetails[status]}`;
  switch (error) {
    case 'networkOffline': return 'Sem conexão com o serviço. Verifique a rede e tente novamente.';
    case 'profileChanged': return 'A conta ativa mudou. Consulte a sessão novamente.';
    case 'denied': return 'A autorização foi cancelada ou recusada no navegador.';
    case 'timeout': return 'O tempo para autorizar no navegador terminou. Tente novamente.';
    case 'browser': return 'Não foi possível abrir o navegador.';
    case 'busy': return 'Uma operação da conta está em andamento. Tente novamente em instantes.';
    case 'permissionDenied': return 'Seu papel atual na organização não permite esta ação na IA.';
    case 'unauthenticated': return 'Sua sessão no aplicativo precisa ser renovada. Entre novamente.';
    default: return fallback;
  }
}

function sessionErrorStatus(error: unknown): ChatGptStatus | undefined {
  switch (error) {
    case 'planUsageDenied':
    case 'limitReached':
    case 'disconnected':
    case 'reconnectRequired': return error;
    default: return undefined;
  }
}

type Props = { client: SupabaseClient; userId: string; organizationId: string; role: BusinessRole };
type Discovery = { session: ChatGptSessionSummary; models: ChatGptModel[]; status?: ChatGptStatus; error?: string };

export default function ChatGptAccountSettings(props: Props) {
  if (!canPerform(props.role, 'ai', 'read')) return null;
  return <section className="chatgpt-account" aria-labelledby="chatgpt-account-heading">
    <h2 id="chatgpt-account-heading">Conta ChatGPT/Codex</h2>
    {isTauri() ? <DesktopAccount {...props} /> : <p>Abra o aplicativo desktop para usar a conta ChatGPT/Codex.</p>}
  </section>;
}

function DesktopAccount({ client, userId, organizationId, role }: Props) {
  const canOperate = canPerform(role, 'ai', 'operate');
  const [session, setSession] = useState<ChatGptSessionSummary | null>(null);
  const [sessionAttempt, setSessionAttempt] = useState(0);
  const [discovery, setDiscovery] = useState<Discovery | null>(null);
  const [modelAttempt, setModelAttempt] = useState(0);
  const [accountChoice, setAccountChoice] = useState('');
  const [savedModel, setSavedModel] = useState<string | null>(null);
  const [modelChoice, setModelChoice] = useState('');
  const [preferenceReady, setPreferenceReady] = useState(false);
  const [pending, setPending] = useState<'signIn' | 'disconnect' | 'preference' | null>(null);
  const [sessionProblem, setSessionProblem] = useState<{ status?: ChatGptStatus; message?: string } | null>(null);
  const [actionError, setActionError] = useState('');
  const [preferenceError, setPreferenceError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    async function readSession() {
      try {
        const next = await chatGptSession(organizationId);
        if (!active) return;
        setSession(next);
        if (next.status === 'connecting') timer = window.setTimeout(readSession, 1000);
      } catch (error) {
        if (!active) return;
        setSession(null);
        const status = sessionErrorStatus(error);
        setSessionProblem(status ? { status } : {
          message: authMessage(error, 'Não foi possível consultar a sessão ChatGPT/Codex.'),
        });
      }
    }
    void readSession();
    return () => { active = false; window.clearTimeout(timer); };
  }, [organizationId, sessionAttempt]);

  const canDiscover = !!session?.planUsageEnabled && (session.status === 'connected' || session.status === 'limitReached');
  useEffect(() => {
    if (!session || !canDiscover) return;
    let active = true;
    async function discover(current: ChatGptSessionSummary) {
      let models: ChatGptModel[];
      try {
        models = await chatGptListModels(organizationId, {
          expectedActiveProfileId: current.activeProfileId ?? undefined,
        });
      } catch (error) {
        if (!active) return;
        const status = sessionErrorStatus(error);
        const message = status ? undefined : authMessage(error, 'Não foi possível descobrir os modelos.');
        setDiscovery({ session: current, models: [], status, error: message });
        return;
      }

      if (!active) return;
      setDiscovery({ session: current, models, status: 'connected' });
      try {
        const { data, error } = await client.from('ai_model_preferences').select('preferred_model')
          .eq('organization_id', organizationId).eq('user_id', userId).maybeSingle();
        if (error) throw error;
        if (!active) return;
        setSavedModel(data?.preferred_model ?? null);
        setModelChoice(models.find(model => model.slug === data?.preferred_model)?.slug ?? '');
        setPreferenceReady(true);
      } catch {
        if (active) setPreferenceError('Não foi possível carregar o modelo preferido.');
      }
    }
    void discover(session);
    return () => { active = false; };
  }, [session, canDiscover, modelAttempt, client, organizationId, userId]);

  const currentDiscovery = discovery?.session === session ? discovery : null;
  const status = currentDiscovery?.status ?? session?.status;
  const needsReconnect = sessionProblem?.status === 'planUsageDenied' || sessionProblem?.status === 'reconnectRequired';
  const connecting = pending === 'signIn' || status === 'connecting';
  const displayedStatus = connecting ? 'connecting' : status ?? sessionProblem?.status;
  const models = currentDiscovery?.models ?? [];
  const preferredModel = models.find(model => model.slug === savedModel);
  const otherAccounts = session?.profiles.filter(profile => profile.id !== session.activeProfileId) ?? [];
  const busy = pending !== null || connecting;
  const showModelSection = canDiscover && (status === 'connected' || status === 'limitReached');

  function resetModelView() {
    setDiscovery(null);
    setSavedModel(null);
    setModelChoice('');
    setPreferenceReady(false);
    setPreferenceError('');
  }

  async function changeSession(kind: 'signIn' | 'disconnect', command: () => Promise<ChatGptSessionSummary>) {
    if (!canOperate || busy) return;
    setPending(kind);
    setActionError('');
    setNotice('');
    try {
      const next = await command();
      resetModelView();
      setAccountChoice('');
      setSession(next);
      setSessionProblem(null);
      if (next.remoteRevocationConfirmed === false) {
        setNotice('Conta desconectada deste dispositivo. A revogação remota não pôde ser confirmada.');
      }
    } catch (error) {
      setActionError(authMessage(error, kind === 'signIn'
        ? 'Não foi possível autorizar a conta ChatGPT/Codex.' : 'Não foi possível desconectar a conta.'));
    } finally {
      setPending(null);
    }
  }

  function reconnect() {
    const options = { consent: displayedStatus === 'planUsageDenied' };
    const profileId = session?.activeProfileId;
    return changeSession('signIn', () => chatGptSignIn(
      organizationId, profileId ? { ...options, profileId } : options,
    ));
  }

  function refreshModels() {
    resetModelView();
    setNotice('');
    setActionError('');
    setModelAttempt(attempt => attempt + 1);
  }

  async function savePreference() {
    if (!canOperate || busy || !preferenceReady || modelChoice === (savedModel ?? '')) return;
    if (modelChoice && !models.some(model => model.slug === modelChoice)) return;
    setPending('preference');
    setPreferenceError('');
    setNotice('');
    try {
      const { error } = await client.from('ai_model_preferences').upsert({
        organization_id: organizationId, user_id: userId, preferred_model: modelChoice || null,
      }, { onConflict: 'organization_id,user_id' });
      if (error) throw error;
      setSavedModel(modelChoice || null);
      setNotice('Preferência salva.');
    } catch {
      setPreferenceError('Não foi possível salvar o modelo preferido.');
    } finally {
      setPending(null);
    }
  }

  async function manageUsage(event: MouseEvent<HTMLAnchorElement>) {
    event.preventDefault();
    setActionError('');
    try { await openUrl(usageUrl); }
    catch { setActionError('Não foi possível abrir a página de uso do ChatGPT.'); }
  }

  return <>
    <div role="status">
      {displayedStatus ? <>
        <p><strong>{statusLabels[displayedStatus]}</strong></p>
        {statusDetails[displayedStatus] && <p>{statusDetails[displayedStatus]}</p>}
      </> : !sessionProblem && <p>Consultando a sessão ChatGPT/Codex…</p>}
      {pending === 'disconnect' && <p>Desconectando…</p>}
      {pending === 'preference' && <p>Salvando preferência…</p>}
      {showModelSection && !currentDiscovery && !connecting && <p>Descobrindo modelos disponíveis…</p>}
      {notice && <p>{notice}</p>}
    </div>
    {sessionProblem && <>
      {sessionProblem.message && <p role="alert">{sessionProblem.message}</p>}
      <div className="chatgpt-account-actions">
        {needsReconnect ? canOperate && <button type="button" className="secondary" disabled={busy}
          onClick={() => void reconnect()}>Reconectar</button> : <button type="button" className="secondary" onClick={() => {
          setSessionProblem(null);
          setSessionAttempt(attempt => attempt + 1);
        }}>Tentar novamente</button>}
        {sessionProblem.status === 'limitReached' && <a href={usageUrl} onClick={manageUsage}>Gerenciar uso</a>}
      </div>
    </>}
    {session && status && <>
      {status !== 'disconnected' && status !== 'connecting' && <dl className="chatgpt-account-details">
        {session.email && <><dt>Conta</dt><dd>{session.email}</dd></>}
        {session.workspace && <><dt>Workspace</dt><dd>{session.workspace}</dd></>}
        <dt>Uso do plano</dt><dd>{session.planUsageEnabled && status !== 'planUsageDenied' ? 'Habilitado' : 'Indisponível'}</dd>
      </dl>}
      <div className="chatgpt-account-actions">
        {canOperate && status === 'disconnected' && <button type="button" disabled={busy}
          onClick={() => void changeSession('signIn', () => chatGptSignIn(organizationId))}>Continuar com ChatGPT</button>}
        {canOperate && status !== 'disconnected' && status !== 'connecting' && <>
          <button type="button" className="secondary" disabled={busy} onClick={() => void reconnect()}>Reconectar</button>
          <button type="button" className="danger" disabled={busy}
            onClick={() => void changeSession('disconnect', () => chatGptDisconnect(organizationId))}>Desconectar</button>
        </>}
        {status !== 'disconnected' && status !== 'connecting' && <a href={usageUrl} onClick={manageUsage}>Gerenciar uso</a>}
      </div>
      {canOperate && status !== 'connecting' && (status !== 'disconnected' || session.profiles.length > 0) && <div className="chatgpt-account-actions">
        <label>Conta para trocar
          <select value={accountChoice} disabled={busy} onChange={event => setAccountChoice(event.target.value)}>
            <option value="">Outra conta no navegador</option>
            {otherAccounts.map(profile => <option key={profile.id} value={profile.id}>
              {[profile.email, profile.workspace].filter(Boolean).join(' · ') || 'Conta salva'}
            </option>)}
          </select>
        </label>
        <button type="button" className="secondary" disabled={busy} onClick={() => void changeSession('signIn', () =>
          chatGptSignIn(organizationId, accountChoice ? { profileId: accountChoice } : { newAccount: true }))}>Trocar conta</button>
      </div>}
    </>}
    {actionError && <p role="alert">{actionError}</p>}
    {showModelSection && !connecting && <div className="chatgpt-models">
      <h3>Modelos disponíveis</h3>
      {currentDiscovery?.error && <p role="alert">{currentDiscovery.error}</p>}
      {preferenceError && <p role="alert">{preferenceError}</p>}
      {currentDiscovery?.status === 'connected' && models.length === 0 && <p>Nenhum modelo disponível para esta conta.</p>}
      {canOperate && preferenceReady && (models.length > 0 || savedModel) ? <div className="chatgpt-account-actions">
        <label>Modelo preferido
          <select value={modelChoice} disabled={busy} onChange={event => setModelChoice(event.target.value)}>
            <option value="">Sem preferência</option>
            {models.map(model => <option key={model.slug} value={model.slug}>{model.displayName}</option>)}
          </select>
        </label>
        <button type="button" disabled={busy || modelChoice === (savedModel ?? '')}
          onClick={() => void savePreference()}>Salvar preferência</button>
      </div> : models.length > 0 && <>
        <ul>{models.map(model => <li key={model.slug}>{model.displayName}</li>)}</ul>
        {preferredModel && <p>Modelo preferido <strong>{preferredModel.displayName}</strong></p>}
      </>}
      {savedModel && !preferredModel && <p>O modelo preferido está indisponível nesta conta.</p>}
      <button type="button" className="secondary" disabled={busy || !currentDiscovery} onClick={refreshModels}>Atualizar modelos</button>
    </div>}
  </>;
}
