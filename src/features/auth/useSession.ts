import { useEffect, useState } from 'react';
import { observeChatGptAppSession } from '../../lib/chatgpt';
import { supabase } from '../../lib/supabase';

type SessionState = { userId: string | null; loading: boolean; restoring: boolean; recoveryMode: boolean };

export function useSession(): SessionState {
  const [session, setSession] = useState<SessionState>({
    userId: null,
    loading: supabase !== null,
    restoring: supabase !== null,
    recoveryMode: false,
  });

  useEffect(() => {
    if (!supabase) return;

    // A saved session may need a slow token refresh. Keep listening after showing Login.
    let active = true;
    const timer = window.setTimeout(() => {
      setSession(current => ({ ...current, loading: false }));
    }, 1000);
    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      if (!active) return;
      window.clearTimeout(timer);
      observeChatGptAppSession(event, session);
      setSession(current => ({
        userId: session?.user.id ?? null,
        loading: false,
        restoring: false,
        recoveryMode: event === 'PASSWORD_RECOVERY' ? true : event === 'SIGNED_OUT' || event === 'USER_UPDATED' ? false : current.recoveryMode,
      }));
    });
    return () => {
      active = false;
      window.clearTimeout(timer);
      subscription.unsubscribe();
    };
  }, []);

  return session;
}
