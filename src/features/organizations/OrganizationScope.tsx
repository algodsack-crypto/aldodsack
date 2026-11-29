import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import type { BusinessRole } from '../../lib/permissions';
import { supabase } from '../../lib/supabase';

type Organization = { id: string; name: string };
type Membership = { organization_id: string; business_role: BusinessRole };
export type OrganizationAccess = Organization & { role: BusinessRole };
type OrganizationContextValue = {
  access: OrganizationAccess[];
  organizationId: string;
  setOrganizationId: (id: string) => void;
  role: BusinessRole;
  message: string;
  scopeDisabled: boolean;
  setScopeDisabled: (disabled: boolean) => void;
};

const OrganizationContext = createContext<OrganizationContextValue | null>(null);
const validRoles: BusinessRole[] = ['administrator', 'manager', 'operator', 'viewer'];

async function loadOrganizationAccess(userId: string | null): Promise<OrganizationAccess[]> {
  const client = supabase;
  if (!client || !userId) throw new Error('Sessão indisponível');
  const [organizations, memberships] = await Promise.all([
    fetchAllPages<Organization>((from, to) => client.from('organizations').select('id,name').order('name').order('id').range(from, to)),
    fetchAllPages<Membership>((from, to) => client.from('organization_members').select('organization_id,business_role').eq('user_id', userId).order('organization_id').range(from, to)),
  ]);
  const roleByOrganization = new Map(memberships.filter(item => validRoles.includes(item.business_role)).map(item => [item.organization_id, item.business_role]));
  return organizations.flatMap(organization => {
    const role = roleByOrganization.get(organization.id);
    return role ? [{ ...organization, role }] : [];
  });
}

export function OrganizationProvider({ children, userId, loadAccess = loadOrganizationAccess }: {
  children: ReactNode;
  userId: string | null;
  loadAccess?: (userId: string | null) => Promise<OrganizationAccess[]>;
}) {
  const [access, setAccess] = useState<OrganizationAccess[]>([]);
  const [organizationId, setOrganizationId] = useState('');
  const [message, setMessage] = useState('Carregando organizações…');
  const [scopeDisabled, setScopeDisabled] = useState(false);

  useEffect(() => {
    let active = true;
    setAccess([]);
    setOrganizationId('');
    setMessage('Carregando organizações…');
    void loadAccess(userId).then(rows => {
      if (!active) return;
      setAccess(rows);
      setOrganizationId(current => rows.some(row => row.id === current) ? current : rows[0]?.id ?? '');
      setMessage(rows.length ? '' : 'Nenhuma organização disponível.');
    }).catch(() => {
      if (active) { setAccess([]); setOrganizationId(''); setMessage('Não foi possível carregar as organizações.'); }
    });
    return () => { active = false; };
  }, [loadAccess, userId]);

  const role = access.find(item => item.id === organizationId)?.role ?? 'viewer';
  const value = useMemo(() => ({ access, organizationId, setOrganizationId, role, message, scopeDisabled, setScopeDisabled }), [access, organizationId, role, message, scopeDisabled]);
  return <OrganizationContext.Provider value={value}>{children}</OrganizationContext.Provider>;
}

export function useOrganization() {
  const context = useContext(OrganizationContext);
  if (!context) throw new Error('useOrganization deve ser usado dentro de OrganizationProvider.');
  return context;
}

export function OrganizationSelector({ disabled = false }: { disabled?: boolean }) {
  const { access, organizationId, setOrganizationId, message, scopeDisabled } = useOrganization();
  if (message) return <span role="status">{message}</span>;
  return <label>Organização
    <select value={organizationId} disabled={disabled || scopeDisabled} onChange={event => setOrganizationId(event.target.value)}>
      {access.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
    </select>
  </label>;
}

function SharedScope({ children, disabled }: { children: (organizationId: string) => ReactNode; disabled: boolean }) {
  const { organizationId, message, setScopeDisabled } = useOrganization();
  useEffect(() => {
    setScopeDisabled(disabled);
    return () => setScopeDisabled(false);
  }, [disabled, setScopeDisabled]);
  if (message) return <p role="status">{message}</p>;
  return <>{children(organizationId)}</>;
}

function LocalOrganizationScope({ children, disabled }: { children: (organizationId: string) => ReactNode; disabled: boolean }) {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState('');
  const [message, setMessage] = useState('Carregando organizações…');
  useEffect(() => {
    let active = true;
    const client = supabase;
    async function load() {
      try {
        if (!client) throw new Error();
        const rows = await fetchAllPages<Organization>((from, to) => client.from('organizations').select('id,name').order('name').order('id').range(from, to));
        if (active) { setOrganizations(rows); setOrganizationId(rows[0]?.id ?? ''); setMessage(rows.length ? '' : 'Nenhuma organização disponível.'); }
      } catch { if (active) setMessage('Não foi possível carregar as organizações.'); }
    }
    void load();
    return () => { active = false; };
  }, []);
  if (message) return <p role="status">{message}</p>;
  return <><label>Organização<select value={organizationId} disabled={disabled} onChange={event => setOrganizationId(event.target.value)}>{organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}</select></label>{children(organizationId)}</>;
}

export default function OrganizationScope({ children, disabled = false }: { disabled?: boolean; children: (organizationId: string) => ReactNode }) {
  const shared = useContext(OrganizationContext);
  return shared ? <SharedScope disabled={disabled}>{children}</SharedScope> : <LocalOrganizationScope disabled={disabled}>{children}</LocalOrganizationScope>;
}
