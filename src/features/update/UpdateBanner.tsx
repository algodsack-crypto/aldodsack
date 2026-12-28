import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { check, type DownloadEvent, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { getVersion } from '@tauri-apps/api/app';
import { supabase } from '../../lib/supabase';

type State = 'idle' | 'available' | 'checking' | 'downloading' | 'ready' | 'mandatory' | 'error';
type Channel = 'stable' | 'beta';
type Metadata = { channel: Channel; minimumVersion: string; mandatory: boolean; target: string; arch: string };
type CachedPolicy = { version: string; minimumVersion: string; currentVersion: string };
const CHECK_INTERVAL_MS = 60_000;
const CHECK_TIMEOUT_MS = 15_000;

function release(update: Update | null) {
  void update?.close?.().catch(() => {});
}

function errorReason(error: unknown) {
  // Tauri errors can contain the signed URL or the signature itself.
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return message.replace(/https?:\/\/\S+/gi, '');
}

function downloadError(error: unknown, downloading: boolean) {
  const reason = errorReason(error);
  if (/timed? out|timeout/i.test(reason)) return `O tempo limite ${downloading ? 'do download' : 'da verificação'} foi atingido. Verifique sua conexão e tente novamente.`;
  if (!downloading) return 'Não foi possível renovar o link de download. Verifique sua conexão e tente novamente.';
  if (/signature|minisign|base64|public key/i.test(reason)) return 'A verificação da assinatura do pacote falhou. Nada foi instalado. Contate o suporte.';
  if (/\b(400|401|403|410)\b|expired|forbidden|unauthorized/i.test(reason)) return 'O link de download pode ter expirado ou o acesso foi recusado. Tente novamente para obter um novo link.';
  if (/\b(404|5\d\d)\b|not found/i.test(reason)) return 'O pacote está indisponível. Tente novamente mais tarde.';
  if (/network|offline|connect|dns|sending request|fetch failed|failed to fetch/i.test(reason)) return 'Falha de conexão durante o download. Verifique sua internet e tente novamente.';
  return 'Não foi possível baixar a atualização. Nada foi instalado. Tente novamente ou contate o suporte.';
}

const REMIND_LATER_MS = 24 * 60 * 60 * 1000;

const semver = /^\d+\.\d+\.\d+$/;
function compare(left: string, right: string) {
  const a = left.split('.').map(Number), b = right.split('.').map(Number);
  for (let index = 0; index < 3; index += 1) if (a[index] !== b[index]) return a[index] - b[index];
  return 0;
}

function metadata(update: Update, requestedChannel: Channel): Metadata | null {
  const raw = update.rawJson;
  const channel = raw.channel;
  const minimumVersion = raw.minimum_version;
  const mandatory = raw.mandatory;
  const target = raw.target;
  const arch = raw.arch;
  if ((channel !== 'stable' && channel !== 'beta') || channel !== requestedChannel || typeof minimumVersion !== 'string' || !semver.test(minimumVersion) || typeof mandatory !== 'boolean' || target !== 'windows' || (arch !== 'x86_64' && arch !== 'aarch64')) return null;
  return { channel, minimumVersion, mandatory, target, arch };
}

function cachedMandatoryPolicy(): CachedPolicy | null {
  try {
    const value = JSON.parse(localStorage.getItem('verified-mandatory-update') ?? 'null') as CachedPolicy | null;
    return value && semver.test(value.version) && semver.test(value.minimumVersion) && semver.test(value.currentVersion) ? value : null;
  } catch { return null; }
}

export default function UpdateBanner({ onMandatoryChange }: { onMandatoryChange?: (mandatory: boolean) => void }) {
  const [channel, setChannel] = useState<Channel>(() => localStorage.getItem('update-channel') === 'beta' ? 'beta' : 'stable');
  const [state, setState] = useState<State>('idle');
  const [version, setVersion] = useState('');
  const [notes, setNotes] = useState('');
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState('');
  const offerRef = useRef<{ version: string; arch: string } | null>(null);
  const mandatoryRef = useRef(false);
  const readyRef = useRef<Update | null>(null);
  const refreshRef = useRef<(requestedVersion?: string) => void>(() => {});
  const modalRef = useRef<HTMLElement | null>(null);
  const deferTimerRef = useRef<number | null>(null);

  function transition(next: State, mandatory = mandatoryRef.current) {
    mandatoryRef.current = mandatory;
    setState(next);
    onMandatoryChange?.(mandatory);
  }

  function clearDeferredTimer() {
    if (deferTimerRef.current !== null) window.clearTimeout(deferTimerRef.current);
    deferTimerRef.current = null;
  }

  function scheduleDeferredUpdate(updateVersion: string, remindAfter: number) {
    clearDeferredTimer();
    const remaining = Math.max(0, remindAfter - Date.now());
    deferTimerRef.current = window.setTimeout(() => {
      deferTimerRef.current = null;
      try {
        const policy = JSON.parse(localStorage.getItem('deferred-update') ?? 'null') as { version?: string; remindAfter?: number } | null;
        if (!policy || policy.version !== updateVersion || typeof policy.remindAfter !== 'number' || Date.now() < policy.remindAfter) return;
        localStorage.removeItem('deferred-update');
      } catch { localStorage.removeItem('deferred-update'); }
      if (offerRef.current?.version === updateVersion && !mandatoryRef.current) transition('available', false);
    }, remaining);
  }

  useEffect(() => {
    function channelChanged(event: Event) {
      const next = (event as CustomEvent<unknown>).detail;
      if (next === 'stable' || next === 'beta') setChannel(next);
    }
    window.addEventListener('update-channel-change', channelChanged);
    return () => window.removeEventListener('update-channel-change', channelChanged);
  }, []);

  useEffect(() => {
    if (!(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) return;
    let active = true;
    clearDeferredTimer();
    offerRef.current = null;
    mandatoryRef.current = false;
    setState('idle');
    setVersion('');
    setNotes('');
    setMessage('');
    setProgress(0);
    onMandatoryChange?.(false);
    let checking: { requestedVersion?: string } | null = null;
    let checkTimer: number | undefined;
    let pendingSignal = false;
    let installedVersion = '';
    let lastSignal = -Infinity;
    const blocked = () => !active || !!readyRef.current;
    function refresh() { void verify(); }
    async function query(stale: () => boolean) {
      if (!installedVersion) installedVersion = await getVersion().catch(() => '');
      if (stale()) return null;
      const session = supabase ? await supabase.auth.getSession() : null;
      if (stale()) return null;
      const token = session?.data.session?.access_token;
      const result = await check({ target: `windows-${channel}`, headers: token ? { Authorization: `Bearer ${token}` } : {}, timeout: CHECK_TIMEOUT_MS });
      if (!stale()) return result;
      release(result);
      return null;
    }
    async function verify(requestedVersion?: string) {
      // A click supersedes an older background check, never an active transfer.
      if (blocked() || checking?.requestedVersion || (checking && !requestedVersion)) return;
      const request = { requestedVersion };
      checking = request;
      const stale = () => blocked() || checking !== request;
      if (requestedVersion) {
        pendingSignal = false;
        setMessage('Verificando a atualização…');
        setProgress(0);
        setState('checking');
      }
      let update: Update | null = null;
      let downloading = false;
      try {
        // The native timeout does not cover session retrieval or a stalled IPC call.
        window.clearTimeout(checkTimer);
        const deadline = new Promise<never>((_, reject) => {
          checkTimer = window.setTimeout(() => reject(new Error('timeout')), CHECK_TIMEOUT_MS);
        });
        update = await Promise.race([query(stale), deadline]);
        if (stale()) return;
        window.clearTimeout(checkTimer);
        const previous = offerRef.current;
        if (!update) {
          if (requestedVersion || mandatoryRef.current) {
            setMessage('A atualização está indisponível. Tente novamente mais tarde.');
            transition('error');
            return;
          }
          clearDeferredTimer();
          offerRef.current = null;
          setMessage('');
          setVersion('');
          setNotes('');
          transition('idle', false);
          return;
        }
        const policy = metadata(update, channel);
        if (!policy || (previous && previous.arch !== policy.arch)) {
          if (!requestedVersion && (previous || mandatoryRef.current)) return;
          setMessage('A atualização recebida é incompatível com este computador e não será instalada.');
          transition('error');
          return;
        }
        const mandatory = policy.mandatory || compare(update.currentVersion, policy.minimumVersion) < 0;
        // Refresh short-lived signed links without interrupting a download or a ready installer.
        offerRef.current = { version: update.version, arch: policy.arch };
        clearDeferredTimer();
        setMessage('');
        setVersion(update.version);
        setNotes(update.body ?? '');
        if (mandatory) {
          localStorage.setItem('verified-mandatory-update', JSON.stringify({ version: update.version, minimumVersion: policy.minimumVersion, currentVersion: update.currentVersion } satisfies CachedPolicy));
        }
        if (requestedVersion && requestedVersion === update.version) {
          downloading = true;
          transition('downloading', mandatory);
          await download(update, stale);
          if (stale()) return;
          // Tauri emits Finished before verifying the signature.
          readyRef.current = update;
          transition('ready');
          return;
        }
        if (mandatory) {
          transition('mandatory', true);
          return;
        }
        const deferred = localStorage.getItem('deferred-update');
        if (deferred) {
          try {
            const policy = JSON.parse(deferred) as { version?: string; remindAfter?: number };
            if (policy.version === update.version && typeof policy.remindAfter === 'number' && Date.now() < policy.remindAfter) {
              transition('idle', false);
              scheduleDeferredUpdate(update.version, policy.remindAfter);
              return;
            }
            localStorage.removeItem('deferred-update');
          } catch { localStorage.removeItem('deferred-update'); }
        }
        transition('available', false);
      } catch (error) {
        if (stale()) return;
        if (requestedVersion) {
          setMessage(downloadError(error, downloading));
          transition('error');
          return;
        }
        if (offerRef.current) return;
        const cached = cachedMandatoryPolicy();
        const currentVersion = semver.test(installedVersion) ? installedVersion : cached?.currentVersion ?? '';
        if (cached && semver.test(currentVersion) && compare(currentVersion, cached.minimumVersion) < 0) {
          setVersion(cached.version);
          setMessage('Sem conexão. Esta atualização obrigatória já havia sido verificada; conecte-se à internet e tente novamente.');
          transition('mandatory', true);
        } else {
          if (cached && semver.test(currentVersion) && compare(currentVersion, cached.minimumVersion) >= 0) localStorage.removeItem('verified-mandatory-update');
          setMessage('Sem conexão com o serviço de atualizações. Você pode continuar usando o aplicativo.');
          transition('error', false);
        }
      } finally {
        if (update !== readyRef.current) release(update);
        if (checking === request) {
          window.clearTimeout(checkTimer);
          checking = null;
          if (pendingSignal) {
            pendingSignal = false;
            refresh();
          }
        }
      }
    }
    function published() {
      // Anyone can send a public broadcast. Ignore its contents and rate-limit feed checks.
      if (blocked() || checking?.requestedVersion || performance.now() - lastSignal < 5_000) return;
      lastSignal = performance.now();
      if (checking) pendingSignal = true;
      else refresh();
    }
    function visible() {
      if (document.visibilityState === 'visible') refresh();
    }
    refreshRef.current = verify;
    refresh();
    const interval = window.setInterval(refresh, CHECK_INTERVAL_MS);
    window.addEventListener('focus', refresh);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', visible);
    let subscription: ReturnType<NonNullable<typeof supabase>['channel']> | undefined;
    try {
      subscription = supabase?.channel('desktop-updates-' + channel)
        .on('broadcast', { event: 'published' }, published)
        .subscribe();
    } catch { /* Keep polling when WebSockets are unavailable. */ }
    return () => {
      active = false;
      window.clearTimeout(checkTimer);
      clearDeferredTimer();
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', visible);
      if (subscription) void supabase?.removeChannel(subscription).catch(() => {});
      release(readyRef.current);
      offerRef.current = null;
      readyRef.current = null;
    };
  }, [channel]);

  useEffect(() => {
    if (!mandatoryRef.current) return;
    const modal = modalRef.current;
    (modal?.querySelector<HTMLElement>('button:not([disabled])') ?? modal)?.focus();
  }, [state]);

  function download(update: Update, stale: () => boolean) {
    let downloaded = 0, total = 0;
    return update.download((event: DownloadEvent) => {
      if (stale()) return;
      if (event.event === 'Started') total = event.data.contentLength ?? 0;
      if (event.event === 'Progress') downloaded += event.data.chunkLength;
      if (event.event === 'Finished') setProgress(100);
      else if (total) setProgress(Math.min(99, Math.round((downloaded / total) * 100)));
    });
  }

  async function installAndRestart() {
    const update = readyRef.current;
    if (!update) return;
    try {
      await update.install();
      localStorage.removeItem('verified-mandatory-update');
      await relaunch();
    } catch {
      if (readyRef.current !== update) return;
      readyRef.current = null;
      release(update);
      setMessage('Não foi possível instalar. O aplicativo atual permanece intacto. Reinicie e tente novamente; se persistir, use o instalador assinado mais recente.');
      transition('error');
    }
  }

  function defer() {
    const remindAfter = Date.now() + REMIND_LATER_MS;
    localStorage.setItem('deferred-update', JSON.stringify({ version, remindAfter }));
    transition('idle', false);
    scheduleDeferredUpdate(version, remindAfter);
  }

  if (state === 'idle') return null;
  const mandatory = mandatoryRef.current;
  const content = <>
    <div><strong>{mandatory ? 'Atualização necessária' : state === 'error' ? 'Atualização não instalada' : 'Atualização disponível'}</strong>{version && <span> — versão {version}</span>}</div>
    {notes && <p>{notes}</p>}
    {message && <p>{message}</p>}
    {state === 'downloading' && <><progress max="100" value={progress} aria-label="Progresso do download" /><span>{progress}%</span></>}
    {state === 'ready' && <p>Atualização pronta para instalar. O aplicativo será reiniciado sem precisar desinstalar.</p>}
    <div className="update-actions">
      {(state === 'available' || state === 'mandatory' || state === 'error') &&
        <button type="button" onClick={() => refreshRef.current(offerRef.current ? version : undefined)}>
          {state === 'error' || !offerRef.current ? 'Tentar novamente' : 'Baixar atualização'}
        </button>}
      {state === 'ready' && <button type="button" onClick={() => void installAndRestart()}>Instalar e reiniciar</button>}
      {!mandatory && state === 'available' && <button type="button" className="secondary" onClick={defer}>Lembrar mais tarde</button>}
    </div>
  </>;
  return mandatory ? createPortal(<div className="update-blocker"><section ref={modalRef} tabIndex={-1} className="update-modal" role="dialog" aria-modal="true" aria-label="Atualização obrigatória" onKeyDown={event => {
    if (event.key !== 'Tab') return;
    const controls = [...(modalRef.current?.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])') ?? [])];
    if (!controls.length) { event.preventDefault(); modalRef.current?.focus(); return; }
    const first = controls[0], last = controls[controls.length - 1];
    if (controls.length === 1 || (!event.shiftKey && document.activeElement === last)) {
      event.preventDefault(); first.focus();
    } else if (event.shiftKey && (document.activeElement === first || document.activeElement === modalRef.current)) {
      event.preventDefault(); last.focus();
    }
  }}>{content}</section></div>, document.body) : <section className="update-banner update-sidebar-notice" role="status" aria-live="polite">{content}</section>;
}
