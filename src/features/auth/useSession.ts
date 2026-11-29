import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

type SessionState = { userId: string | null; loading: boolean };

export function useSession(): SessionState {
  const [session, setSession] = useState<SessionState>({
    userId: null,
    loading: supabase !== null,
  });

  useEffect(() => {
    if (!supabase) return;

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setSession({ userId: session?.user.id ?? null, loading: false });
    });
    return () => subscription.unsubscribe();
  }, []);

  return session;
}
