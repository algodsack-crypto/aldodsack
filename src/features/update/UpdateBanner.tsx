import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { check, type DownloadEvent, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { getVersion } from '@tauri-apps/api/app';
import { supabase } from '../../lib/supabase';

type State = 'idle' | 'available' | 'downloading' | 'ready' | 'mandatory' | 'error';
type Channel = 'stable' | 'beta';
type Metadata = { channel: Channel; minimumVersion: string; mandatory: boolean; target: string; arch: string };
type CachedPolicy = { version: string; minimumVersion: string; currentVersion: string };
const CHECK_INTERVAL_MS = 60_000;

function release(update: Update | null) {
  void update?.close?.().catch(() => {});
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
  const updateRef = useRef<Update | null>(null);
  const mandatoryRef = useRef(false);
  const transferRef = useRef<Update | null>(null);
  const refreshRef = useRef<() => void>(() => {});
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
      if (updateRef.current?.version === updateVersion && !mandatoryRef.current) transition('available', false);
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
    updateRef.current = null;
    mandatoryRef.current = false;
    setState('idle');
    setVersion('');
    setNotes('');
    setMessage('');
    setProgress(0);
    onMandatoryChange?.(false);
    let checking = false;
    let pendingSignal = false;
    let installedVersion = '';
    let lastSignal = -Infinity;
    const blocked = () => !active || !!transferRef.current;
    async function refresh() {
      if (blocked() || checking) return;
      checking = true;
      try {
        if (!installedVersion) installedVersion = await getVersion().catch(() => '');
        if (blocked()) return;
        const session = supabase ? await supabase.auth.getSession() : null;
        const token = session?.data.session?.access_token;
        const update = await check({ target: `windows-${channel}`, headers: token ? { Authorization: `Bearer ${token}` } : {}, timeout: 15_000 });
        if (blocked()) {
          if (update !== updateRef.current) release(update);
          return;
        }
        const previous = updateRef.current;
        if (!update) {
          clearDeferredTimer();
          release(previous);
          updateRef.current = null;
          setMessage('');
          setVersion('');
          setNotes('');
          transition('idle', false);
          return;
        }
        const policy = metadata(update, channel);
        if (!policy) {
          release(update);
          if (previous || mandatoryRef.current) return;
          setMessage('A atualização recebida é incompatível com este computador e não será instalada.');
          transition('error', false);
          return;
        }
        const mandatory = policy.mandatory || compare(update.currentVersion, policy.minimumVersion) < 0;
        // Refresh short-lived signed links without interrupting a download or a ready installer.
        if (previous !== update) release(previous);
        updateRef.current = update;
        clearDeferredTimer();
        setMessage('');
        setVersion(update.version);
        setNotes(update.body ?? '');
        if (mandatory) {
          localStorage.setItem('verified-mandatory-update', JSON.stringify({ version: update.version, minimumVersion: policy.minimumVersion, currentVersion: update.currentVersion } satisfies CachedPolicy));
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
      } catch {
        if (blocked() || updateRef.current) return;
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
        checking = false;
        if (pendingSignal) {
          pendingSignal = false;
          void refresh();
        }
      }
    }
    function published() {
      // Anyone can send a public broadcast. Ignore its contents and rate-limit feed checks.
      if (blocked() || performance.now() - lastSignal < 5_000) return;
      lastSignal = performance.now();
      if (checking) pendingSignal = true;
      else void refresh();
    }
    function visible() {
      if (document.visibilityState === 'visible') void refresh();
    }
    refreshRef.current = refresh;
    void refresh();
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
      clearDeferredTimer();
      window.clearInterval(interval);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', visible);
      if (subscription) void supabase?.removeChannel(subscription).catch(() => {});
      release(updateRef.current);
      updateRef.current = null;
      transferRef.current = null;
    };
  }, [channel]);

  useEffect(() => {
    if (!mandatoryRef.current) return;
    const modal = modalRef.current;
    (modal?.querySelector<HTMLElement>('button:not([disabled])') ?? modal)?.focus();
  }, [state]);

  async function download() {
    const update = updateRef.current;
    if (!update) {
      setMessage('Conecte-se à internet e reinicie a verificação para baixar a atualização.');
      transition(mandatoryRef.current ? 'mandatory' : 'error', mandatoryRef.current);
      return;
    }
    if (transferRef.current) return;
    transferRef.current = update;
    setMessage('');
    setProgress(0);
    let downloaded = 0, total = 0;
    try {
      transition('downloading', mandatoryRef.current);
      await update.download((event: DownloadEvent) => {
        if (transferRef.current !== update) return;
        if (event.event === 'Started') total = event.data.contentLength ?? 0;
        if (event.event === 'Progress') downloaded += event.data.chunkLength;
        if (event.event === 'Finished') setProgress(100);
        else if (total) setProgress(Math.min(99, Math.round((downloaded / total) * 100)));
      });
      if (transferRef.current !== update) {
        release(update);
        return;
      }
      transition('ready', mandatoryRef.current);
    } catch {
      if (transferRef.current !== update) return;
      transferRef.current = null;
      setMessage('O download ou a assinatura do pacote falhou. Nada foi instalado. Tente novamente ou contate o suporte.');
      transition(mandatoryRef.current ? 'mandatory' : 'error', mandatoryRef.current);
    }
  }

  async function installAndRestart() {
    const update = transferRef.current;
    if (!update) return;
    try {
      await update.install();
      localStorage.removeItem('verified-mandatory-update');
      await relaunch();
    } catch {
      if (transferRef.current !== update) return;
      transferRef.current = null;
      setMessage('Não foi possível instalar. O aplicativo atual permanece intacto. Reinicie e tente novamente; se persistir, use o instalador assinado mais recente.');
      transition(mandatoryRef.current ? 'mandatory' : 'error', mandatoryRef.current);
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
      {(state === 'available' || state === 'mandatory' || state === 'error') && updateRef.current && <button type="button" onClick={() => void download()}>Baixar atualização</button>}
      {state === 'ready' && <button type="button" onClick={() => void installAndRestart()}>Instalar e reiniciar</button>}
      {!mandatory && state === 'available' && <button type="button" className="secondary" onClick={defer}>Lembrar mais tarde</button>}
      {(state === 'error' || (state === 'mandatory' && !updateRef.current)) && <button type="button" onClick={() => refreshRef.current()}>Tentar novamente</button>}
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
