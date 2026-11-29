import { useEffect, useState } from 'react';
import { check } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { supabase } from '../../lib/supabase';

type State = 'checking' | 'current' | 'available' | 'installing' | 'error';

export default function UpdateBanner() {
  const [state, setState] = useState<State>('checking');
  const [version, setVersion] = useState('');
  const [install, setInstall] = useState<null | (() => Promise<void>)>(null);

  useEffect(() => {
    if (!(window as Window & { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__) {
      setState('current');
      return;
    }
    void (async () => {
      try {
        const session = supabase ? await supabase.auth.getSession() : null;
        const token = session?.data.session?.access_token;
        const update = await check({ headers: token ? { Authorization: `Bearer ${token}` } : {} });
        if (!update) return setState('current');
        setVersion(update.version);
        setInstall(() => async () => {
          try {
            setState('installing');
            await update.downloadAndInstall();
            await relaunch();
          } catch {
            setState('error');
          }
        });
        setState('available');
      } catch {
        setState('error');
      }
    })();
  }, []);

  if (state === 'current') return null;
  return (
    <aside className="update-banner" role={state === 'error' ? 'status' : 'alert'}>
      {state === 'checking' && 'Verificando atualizações…'}
      {state === 'available' && <><span>Nova versão {version} disponível.</span><button onClick={() => void install?.()}>Instalar atualização</button></>}
      {state === 'installing' && 'Instalando atualização… O aplicativo será reiniciado.'}
      {state === 'error' && 'Não foi possível verificar atualizações agora.'}
    </aside>
  );
}
