import { useEffect, useState, type ReactNode } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { supabase } from '../../lib/supabase';

type Organization = { id: string; name: string };

export default function OrganizationScope({ children, disabled = false }: {
  disabled?: boolean;
  children: (organizationId: string) => ReactNode;
}) {
  const [organizations, setOrganizations] = useState<Organization[]>([]);
  const [organizationId, setOrganizationId] = useState('');
  const [message, setMessage] = useState('Carregando organizações…');

  useEffect(() => {
    let active = true;
    const client = supabase;
    async function load() {
      try {
        if (!client) throw new Error();
        const rows = await fetchAllPages<Organization>((from, to) =>
          client.from('organizations').select('id,name').order('name').order('id').range(from, to));
        if (active) {
          setOrganizations(rows);
          setOrganizationId(rows[0]?.id ?? '');
          setMessage(rows.length ? '' : 'Nenhuma organização disponível.');
        }
      } catch {
        if (active) setMessage('Não foi possível carregar as organizações.');
      }
    }
    void load();
    return () => { active = false; };
  }, []);

  if (message) return <p role="status">{message}</p>;
  return <>
    <label>Organização
      <select value={organizationId} disabled={disabled} onChange={event => setOrganizationId(event.target.value)}>
        {organizations.map(org => <option key={org.id} value={org.id}>{org.name}</option>)}
      </select>
    </label>
    {children(organizationId)}
  </>;
}
