import { useEffect, useState } from 'react';
import { observeChatGptAppSession } from '../../lib/chatgpt';
import { supabase } from '../../lib/supabase';

type SessionState = { userId: string | null; loading: boolean; recoveryMode: boolean };

export function useSession(): SessionState {
  const [session, setSession] = useState<SessionState>({
    userId: null,
    loading: supabase !== null,
    recoveryMode: false,
  });

  useEffect(() => {
    if (!supabase) return;

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event, session) => {
      observeChatGptAppSession(event, session);
      setSession(current => ({
        userId: session?.user.id ?? null,
        loading: false,
        recoveryMode: event === 'PASSWORD_RECOVERY' ? true : event === 'SIGNED_OUT' || event === 'USER_UPDATED' ? false : current.recoveryMode,
      }));
    });
    return () => subscription.unsubscribe();
  }, []);

  return session;
}
