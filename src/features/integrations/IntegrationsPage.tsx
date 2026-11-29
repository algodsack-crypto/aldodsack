import { useEffect, useState } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';

type Account = { id: string; channel: string; name: string; status: string };
const labels = new Map(Object.entries({
  disconnected: 'Desconectada', pending: 'Pendente', connected: 'Conectada', expired: 'Expirada', error: 'Erro',
}));

export function AccountList({ accounts }: { accounts: Account[] }) {
  if (!accounts.length) return <p>Nenhuma conta vinculada.</p>;
  return <ul>{accounts.map(account => <li key={account.channel + account.id}>
    {account.name} ({account.channel}) — <span>{labels.get(account.status) ?? 'Estado desconhecido'}</span>
  </li>)}</ul>;
}

function Accounts({ organizationId }: { organizationId: string }) {
  const [rows, setRows] = useState<Account[]>([]);
  const [message, setMessage] = useState('Carregando contas…');
  useEffect(() => {
    let active = true;
    const client = supabase;
    async function load() {
      try {
        if (!client) throw new Error();
        const accounts = await fetchAllPages<Account>((from, to) => client.from('marketplace_accounts')
          .select('id,channel,name,status').eq('organization_id', organizationId)
          .order('channel').order('id').range(from, to));
        if (active) { setRows(accounts); setMessage(''); }
      } catch {
        if (active) setMessage('Não foi possível carregar as contas.');
      }
    }
    void load();
    return () => { active = false; };
  }, [organizationId]);
  return message ? <p role="status">{message}</p> : <AccountList accounts={rows} />;
}

export default function IntegrationsPage() {
  return <><h1>Integrações</h1><OrganizationScope>{id => <Accounts key={id} organizationId={id} />}</OrganizationScope></>;
}
