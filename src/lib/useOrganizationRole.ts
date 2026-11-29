import { useEffect, useState } from 'react';
import type { BusinessRole } from './permissions';
import { supabase } from './supabase';

// Membership RLS returns only the signed-in user's row.
export function useOrganizationRole(org: string) {
  const [role, setRole] = useState<BusinessRole>('viewer');
  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const result = await supabase?.from('organization_members').select('business_role')
          .eq('organization_id', org).order('user_id').range(0, 0);
        if (active && result?.data?.[0]) setRole(result.data[0].business_role);
      } catch { /* Read-only controls while a membership cannot be verified. */ }
    }
    void load();
    return () => { active = false; };
  }, [org]);
  return role;
}
