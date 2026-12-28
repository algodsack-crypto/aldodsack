import { createContext, useCallback, useContext, useEffect, useReducer, useState, type ReactNode } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import type { BusinessRole } from '../../lib/permissions';
import { supabase } from '../../lib/supabase';

type Organization = { id: string; name: string };
type Membership = { organization_id: string; business_role: BusinessRole };
export type OrganizationAccess = Organization & { role: BusinessRole };

const loadTimeoutMs = 15_000;
const retryDelayMs = 30_000;
const messages = {
  loading: 'Carregando organizações…',
  timeout: 'O tempo limite para carregar as organizações foi excedido.',
  error: 'Não foi possível carregar as organizações.',
  empty: 'Nenhuma organização disponível.',
  ready: '',
};
type LoadStatus = keyof typeof messages;
type OrganizationContextValue = {
  access: OrganizationAccess[];
  organizationId: string;
  setOrganizationId: (id: string) => void;
  role: BusinessRole;
  message: string;
  status: LoadStatus;
  retry: () => void;
  scopeDisabled: boolean;
  setScopeDisabled: (disabled: boolean) => void;
};

const OrganizationContext = createContext<OrganizationContextValue | null>(null);
const validRoles: BusinessRole[] = ['administrator', 'manager', 'operator', 'viewer'];

async function loadOrganizations(signal: AbortSignal) {
  const client = supabase;
  if (!client) throw new Error('Supabase indisponível');
  return fetchAllPages<Organization>((from, to) => {
    const query = client.from('organizations').select('id,name').order('name').order('id');
    query.abortSignal?.(signal);
    return query.range(from, to);
  });
}

async function loadOrganizationAccess(userId: string, signal: AbortSignal): Promise<OrganizationAccess[]> {
  const client = supabase;
  if (!client) throw new Error('Sessão indisponível');
  const [organizations, memberships] = await Promise.all([
    loadOrganizations(signal),
    fetchAllPages<Membership>((from, to) => {
      const query = client.from('organization_members').select('organization_id,business_role').eq('user_id', userId).order('organization_id');
      query.abortSignal?.(signal);
      return query.range(from, to);
    }),
  ]);
  const roleByOrganization = new Map(memberships.filter(item => validRoles.includes(item.business_role)).map(item => [item.organization_id, item.business_role]));
  return organizations.flatMap(organization => {
    const role = roleByOrganization.get(organization.id);
    return role ? [{ ...organization, role }] : [];
  });
}

function useOrganizationList<T extends Organization>(load: (signal: AbortSignal) => Promise<T[]>) {
  const [access, setAccess] = useState<T[]>([]);
  const [organizationId, setOrganizationId] = useState('');
  const [status, setStatus] = useState<LoadStatus>('loading');
  const [attempt, retry] = useReducer(value => value + 1, 0);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setAccess([]);
    setOrganizationId('');
    setStatus('loading');
    // Bound the entire paginated read, even if the request ignores cancellation.
    const timer = window.setTimeout(() => {
      controller.abort();
      setStatus('timeout');
    }, loadTimeoutMs);

    async function run() {
      try {
        const rows = await load(signal);
        if (signal.aborted) return;
        setAccess(rows);
        setOrganizationId(rows[0]?.id ?? '');
        setStatus(rows.length ? 'ready' : 'empty');
      } catch {
        if (signal.aborted) return;
        controller.abort();
        setStatus('error');
      } finally {
        window.clearTimeout(timer);
      }
    }
    void run();
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [load, attempt]);

  useEffect(() => {
    if (status !== 'error' && status !== 'timeout') return;
    const timer = window.setTimeout(retry, retryDelayMs);
    window.addEventListener('online', retry);
    window.addEventListener('focus', retry);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('online', retry);
      window.removeEventListener('focus', retry);
    };
  }, [status, retry]);

  return { access, organizationId, setOrganizationId, status, message: messages[status], retry };
}

type ProviderProps = {
  children: ReactNode;
  userId: string | null;
  loadAccess?: (userId: string | null) => Promise<OrganizationAccess[]>;
};

export function OrganizationProvider(props: ProviderProps) {
  return <OrganizationSession key={props.userId} {...props} />;
}

function OrganizationSession({ children, userId, loadAccess }: ProviderProps) {
  const load = useCallback(async (signal: AbortSignal) => {
    if (!userId) throw new Error('Sessão indisponível');
    return loadAccess ? loadAccess(userId) : loadOrganizationAccess(userId, signal);
  }, [loadAccess, userId]);
  const list = useOrganizationList(load);
  const [scopeDisabled, setScopeDisabled] = useState(false);
  const role = list.access.find(item => item.id === list.organizationId)?.role ?? 'viewer';
  return <OrganizationContext.Provider value={{ ...list, role, scopeDisabled, setScopeDisabled }}>{children}</OrganizationContext.Provider>;
}

export function useOrganization() {
  const context = useContext(OrganizationContext);
  if (!context) throw new Error('useOrganization deve ser usado dentro de OrganizationProvider.');
  return context;
}

export function OrganizationStatus({ status, retry }: Pick<OrganizationContextValue, 'status' | 'retry'>) {
  if (status === 'ready') return null;
  const failed = status === 'error' || status === 'timeout';
  return <div className="empty-state">
    <p role={failed ? 'alert' : 'status'}>{messages[status]}</p>
    {failed && <span>Uma nova tentativa será feita automaticamente.</span>}
    {status !== 'loading' && <button type="button" onClick={retry}>Tentar novamente</button>}
  </div>;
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
  const { organizationId, status, retry, setScopeDisabled } = useOrganization();
  useEffect(() => {
    setScopeDisabled(disabled);
    return () => setScopeDisabled(false);
  }, [disabled, setScopeDisabled]);
  if (!organizationId) return <OrganizationStatus status={status} retry={retry} />;
  return <>{children(organizationId)}</>;
}

function LocalOrganizationScope({ children, disabled }: { children: (organizationId: string) => ReactNode; disabled: boolean }) {
  const { access, organizationId, setOrganizationId, status, retry } = useOrganizationList(loadOrganizations);
  if (!organizationId) return <OrganizationStatus status={status} retry={retry} />;
  return <><label>Organização<select value={organizationId} disabled={disabled} onChange={event => setOrganizationId(event.target.value)}>{access.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}</select></label>{children(organizationId)}</>;
}

export default function OrganizationScope({ children, disabled = false }: { disabled?: boolean; children: (organizationId: string) => ReactNode }) {
  const shared = useContext(OrganizationContext);
  return shared ? <SharedScope disabled={disabled}>{children}</SharedScope> : <LocalOrganizationScope disabled={disabled}>{children}</LocalOrganizationScope>;
}
