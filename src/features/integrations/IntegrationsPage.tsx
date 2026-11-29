import { useEffect, useState } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';
import { openUrl } from '@tauri-apps/plugin-opener';

type Account = { id: string; channel: string; name: string; status: string };
const labels = new Map(Object.entries({
  disconnected: 'Desconectada', pending: 'Pendente', connected: 'Conectada', expired: 'Expirada', error: 'Erro',
}));

export function AccountList({ accounts, onConnect }: { accounts: Account[]; onConnect?: (account: Account) => void }) {
  if (!accounts.length) return <p>Nenhuma conta vinculada.</p>;
  return <ul>{accounts.map(account => <li key={account.channel + account.id}>
    {account.name} ({account.channel}) — <span>{labels.get(account.status) ?? 'Estado desconhecido'}</span>
    {account.channel === 'ML' && account.status !== 'connected' && onConnect &&
      <button onClick={() => onConnect(account)}>Conectar Mercado Livre</button>}
    {account.channel === 'Shopee' && account.status !== 'connected' &&
      <button disabled title="Disponível após aprovação da Shopee">Conexão Shopee aguardando aprovação</button>}
  </li>)}</ul>;
}

function Accounts({ organizationId }: { organizationId: string }) {
  const [rows, setRows] = useState<Account[]>([]);
  const [message, setMessage] = useState('Carregando contas…');
  const [name, setName] = useState('');
  const [channel, setChannel] = useState<'ML' | 'Shopee'>('ML');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function load() {
    const client = supabase;
    if (!client) throw new Error();
    const accounts = await fetchAllPages<Account>((from, to) => client.from('marketplace_accounts')
      .select('id,channel,name,status').eq('organization_id', organizationId)
      .order('channel').order('id').range(from, to));
    setRows(accounts);
    setMessage('');
  }
  useEffect(() => {
    let active = true;
    void load().catch(() => { if (active) setMessage('Não foi possível carregar as contas.'); });
    return () => { active = false; };
  }, [organizationId]);
  async function create(event: React.FormEvent) {
    event.preventDefault();
    if (!supabase || !name.trim()) return;
    setBusy(true); setError('');
    const { error: problem } = await supabase.rpc('create_marketplace_account', {
      org: organizationId, provider: channel, account_name: name,
    });
    if (problem) setError('Não foi possível adicionar a conta.');
    else { setName(''); await load(); }
    setBusy(false);
  }
  async function connect(account: Account) {
    if (!supabase) return;
    setBusy(true); setError('');
    const { data, error: problem } = await supabase.functions.invoke('mercado-livre-oauth', {
      body: { org: organizationId, account: account.id, action: 'start' },
    });
    if (problem || typeof data?.url !== 'string') setError('Não foi possível iniciar a conexão.');
    else {
      await openUrl(data.url);
      setMessage('Conclua a autorização no navegador. O estado será atualizado automaticamente.');
      const poll = window.setInterval(() => void load().catch(() => {}), 2500);
      window.setTimeout(() => window.clearInterval(poll), 120000);
    }
    setBusy(false);
  }
  return <>
    <form onSubmit={create}>
      <label>Canal<select value={channel} onChange={event => setChannel(event.target.value as 'ML' | 'Shopee')}><option value="ML">Mercado Livre</option><option value="Shopee">Shopee</option></select></label>
      <label>Nome da conta<input value={name} onChange={event => setName(event.target.value)} required /></label>
      <button disabled={busy}>Adicionar conta</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <AccountList accounts={rows} onConnect={connect} />
  </>;
}

export default function IntegrationsPage() {
  return <><h1>Integrações</h1><OrganizationScope>{id => <Accounts key={id} organizationId={id} />}</OrganizationScope></>;
}
