import { useEffect, useState } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';
import { openUrl } from '@tauri-apps/plugin-opener';

type Account = {
  id: string; channel: string; name: string; status: string;
  capabilities?: string[]; country?: string; contractVersion?: string; lastSyncedAt?: string; diagnostic?: string;
  payment_read_enabled?: boolean; refund_read_enabled?: boolean;
  configurationStatus?: 'configured' | 'unconfigured' | 'unavailable';
  linkedMarketplaceChannel?: string; linkedMarketplaceAccountId?: string; linkedMarketplaceAccountName?: string;
};
const labels = new Map(Object.entries({
  disconnected: 'Desconectada', pending: 'Pendente', connected: 'Conectada', expired: 'Expirada', error: 'Erro',
}));

type ProviderChannel = 'ML'|'Shopee'|'MP';
type ProviderConfiguration = { channel: ProviderChannel; configured: boolean; approved: boolean; redirect_uri?: string };

export function ProviderCredentialsForm({ channel, configured, onSave }: {
  channel: ProviderChannel; configured: boolean;
  onSave: (value: { publicId:string;secret:string;approved:boolean }) => void|Promise<void>;
}) {
  const [publicId,setPublicId]=useState(''),[secret,setSecret]=useState(''),[approved,setApproved]=useState(channel!=='Shopee');
  const provider=channel==='ML'?'Mercado Livre':channel==='MP'?'Mercado Pago':'Shopee';
  const idLabel=channel==='Shopee'?'Partner ID':'ID do aplicativo';
  const secretLabel=channel==='Shopee'?'Partner Key':'Chave secreta';
  async function submit(event:React.FormEvent){event.preventDefault();await onSave({publicId:publicId.trim(),secret,approved:channel==='Shopee'?approved:true});
    setSecret('');}
  return <form className="provider-credentials" onSubmit={submit}>
    <h2>Credenciais do {provider}</h2>
    <p>{configured?'Credenciais configuradas. Preencha novamente apenas para substituí-las.':'Configure as credenciais do aplicativo do provedor.'}</p>
    <label>{idLabel}<input value={publicId} onChange={event=>setPublicId(event.target.value)} autoComplete="off" required /></label>
    <label>{secretLabel}<input type="password" value={secret} onChange={event=>setSecret(event.target.value)}
      autoComplete="new-password" minLength={8} required /></label>
    {channel==='Shopee'&&<label><input type="checkbox" checked={approved} onChange={event=>setApproved(event.target.checked)} />
      Minha aplicação foi aprovada oficialmente pela Shopee</label>}
    <button>Salvar credenciais do {provider}</button>
  </form>;
}

function OrderLinkControl({ account, targets, onConfigure }: {
  account: Account; targets: Account[]; onConfigure: (account: Account, target: Account) => void;
}) {
  const linked = account.linkedMarketplaceChannel && account.linkedMarketplaceAccountId
    ? `${account.linkedMarketplaceChannel}:${account.linkedMarketplaceAccountId}` : '';
  const [selected, setSelected] = useState(linked);
  const target = targets.find(row => `${row.channel}:${row.id}` === selected);
  return <div>
    <label>Conta de pedidos para {account.name}<select value={selected} onChange={event => setSelected(event.target.value)}>
      <option value="">Selecione uma conta</option>
      {targets.map(row => <option key={`${row.channel}:${row.id}`} value={`${row.channel}:${row.id}`}>
        {row.name} ({row.channel})
      </option>)}
    </select></label>
    <button disabled={!target} onClick={() => target && onConfigure(account,target)}>Vincular pedidos</button>
    {account.linkedMarketplaceAccountName && <p>
      Vínculo atual: {account.linkedMarketplaceAccountName} ({account.linkedMarketplaceChannel})
    </p>}
  </div>;
}

function IntegrationDetails({ account }: { account: Account }) {
  if (account.channel === 'MP') return null;
  return <div>
    <p>{account.diagnostic ?? (account.status === 'connected' ? 'Conexão pronta para sincronizar.' : 'Conexão indisponível.')}</p>
    <p>Escopos: {account.capabilities?.length ? account.capabilities.join(', ') : 'nenhum escopo ativo'}</p>
    <p>Contrato: {account.country ?? 'BR'} · {account.contractVersion ?? (account.channel === 'Shopee' ? 'v2' : 'v1')}</p>
    <p>Última sincronização: {account.lastSyncedAt ? new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo',
    }).format(new Date(account.lastSyncedAt)) : 'ainda não sincronizada'}</p>
    {account.channel === 'Shopee' && account.configurationStatus !== 'configured' &&
      <p>Operações de escrita permanecem desativadas até aprovação oficial, credenciais e escopos explícitos.</p>}
  </div>;
}

export function AccountList({ accounts, onConnect, onDisconnect, onDelete, onConfigureLink }: {
  accounts: Account[]; onConnect?: (account: Account) => void; onDisconnect?: (account: Account) => void;
  onDelete?: (account: Account) => void;
  onConfigureLink?: (account: Account, target: Account) => void;
}) {
  if (!accounts.length) return <p>Nenhuma conta vinculada.</p>;
  const targets = accounts.filter(account => account.channel === 'ML' || account.channel === 'Shopee');
  return <ul className="integration-list">{accounts.map(account => <li className="integration-card" key={account.channel + account.id}>
    <div className="integration-card-heading"><strong>{account.name}</strong><span className="status-badge neutral">{account.channel}</span><span className={`status-badge ${account.status === 'connected' ? 'success' : account.status === 'error' || account.status === 'expired' ? 'critical' : 'warning'}`}>{labels.get(account.status) ?? 'Estado desconhecido'}</span></div>
    <IntegrationDetails account={account} />
    {account.channel === 'ML' && onConnect && <button disabled={account.configurationStatus !== 'configured'}
      title={account.configurationStatus === 'configured' ? undefined : 'Configure as credenciais do Mercado Livre'}
      onClick={() => onConnect(account)}>
      {account.status === 'connected' ? 'Reconectar Mercado Livre' : 'Conectar Mercado Livre'}
    </button>}
    {account.channel === 'ML' && account.status === 'connected' && onDisconnect &&
      <button onClick={() => onDisconnect(account)}>Desconectar Mercado Livre</button>}
    {account.channel === 'Shopee' && account.status !== 'connected' && onConnect &&
      <button disabled={account.configurationStatus !== 'configured'}
        title={account.configurationStatus === 'configured' ? undefined : 'Disponível após aprovação da Shopee'}
        onClick={() => onConnect(account)}>Conectar Shopee</button>}
    {account.channel === 'Shopee' && account.status === 'connected' && onConnect && onDisconnect && <>
      <button onClick={() => onConnect(account)}>Reconectar Shopee</button>
      <button onClick={() => onDisconnect(account)}>Desconectar Shopee</button>
    </>}
    {account.channel === 'MP' && <div>
      <span>Pagamentos: {account.payment_read_enabled ? 'ativo' : 'desativado'}</span>{' · '}
      <span>Reembolsos: {account.refund_read_enabled ? 'ativo' : 'desativado'}</span>
      {account.configurationStatus === 'unconfigured' &&
        <p>Configure as credenciais do Mercado Pago no servidor.</p>}
      {account.configurationStatus === 'unavailable' &&
        <p>Não foi possível verificar a configuração do Mercado Pago.</p>}
      {account.status !== 'connected' && onConnect &&
        <button disabled={account.configurationStatus !== 'configured'} onClick={() => onConnect(account)}>
          Conectar Mercado Pago
        </button>}
      {account.status === 'connected' && onDisconnect &&
        <button onClick={() => onDisconnect(account)}>Desconectar Mercado Pago</button>}
      {account.status === 'connected' && onConfigureLink && targets.length > 0 &&
        <OrderLinkControl account={account} targets={targets} onConfigure={onConfigureLink} />}
    </div>}
    {onDelete && <button className="danger" disabled={account.status === 'connected'}
      title={account.status === 'connected' ? 'Desconecte a conta antes de excluir' : undefined}
      onClick={() => onDelete(account)}>Excluir {account.name}</button>}
  </li>)}</ul>;
}

function Accounts({ organizationId }: { organizationId: string }) {
  const [rows, setRows] = useState<Account[]>([]);
  const [message, setMessage] = useState('Carregando contas…');
  const [name, setName] = useState('');
  const [channel, setChannel] = useState<'ML' | 'Shopee' | 'MP'>('ML');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [providerConfigurations,setProviderConfigurations]=useState<ProviderConfiguration[]>([]);
  async function load() {
    const client = supabase;
    if (!client) throw new Error();
    const [accounts, syncJobs, providerResult] = await Promise.all([
      fetchAllPages<Account>((from, to) => client.from('marketplace_accounts')
        .select('id,channel,name,status,capabilities,payment_read_enabled,refund_read_enabled')
        .eq('organization_id', organizationId).order('channel').order('id').range(from, to)),
      fetchAllPages<{channel:string;account_id:string;status:string;updated_at:string}>((from,to) => client
        .from('sync_jobs').select('channel,account_id,status,updated_at').eq('organization_id',organizationId)
        .order('updated_at',{ascending:false}).order('id').range(from,to)),
      client.rpc('get_provider_configuration',{org:organizationId}),
    ]);
    if(providerResult.error)throw providerResult.error;
    setProviderConfigurations((providerResult.data??[]) as ProviderConfiguration[]);
    const lastSync = new Map<string,{status:string;updated_at:string}>();
    for (const job of syncJobs) if (!lastSync.has(`${job.channel}:${job.account_id}`))
      lastSync.set(`${job.channel}:${job.account_id}`,job);
    const resolved = await Promise.all(accounts.map(async account => {
      const sync = lastSync.get(`${account.channel}:${account.id}`);
      if(account.channel==='Shopee'){const {data,error}=await client.functions.invoke('shopee-oauth',{body:{org:organizationId,
        account:account.id,action:'status'}});return {...account,country:'BR',contractVersion:'v2',lastSyncedAt:sync?.updated_at,
        configurationStatus:error?'unavailable':data?.configured?'configured':'unconfigured',
        diagnostic:error?'Não foi possível verificar a configuração da Shopee':data?.approved
          ?(sync?.status==='dead_letter'?'Sincronização requer atenção':'Integração Shopee aprovada e configurada')
          :'Aguardando aprovação oficial e credenciais da Shopee'} as Account}
      if(account.channel==='ML'){const {data,error}=await client.functions.invoke('mercado-livre-oauth',{body:{org:organizationId,
        account:account.id,action:'status'}});const configurationStatus=error?'unavailable':data?.status==='unconfigured'?'unconfigured':'configured';
        return {...account,country:'BR',contractVersion:'v1',lastSyncedAt:sync?.updated_at,configurationStatus,
          diagnostic:configurationStatus==='unconfigured'?'Configure as credenciais do Mercado Livre':configurationStatus==='unavailable'
            ?'Não foi possível verificar a configuração do Mercado Livre':account.status==='connected'
              ?(sync?.status==='dead_letter'?'Sincronização requer atenção':'Sincronização saudável'):'Reconecte para retomar a sincronização'} as Account}
      const [{ data, error }, link] = await Promise.all([
        client.functions.invoke('mercado-pago-oauth', {
          body: { org: organizationId, account: account.id, action: 'status' },
        }),
        client.rpc('get_mercado_pago_account_link', {
          requested_org: organizationId, requested_mp_account: account.id,
        }),
      ]);
      const current = Array.isArray(link.data) ? link.data[0] : null;
      return { ...account, configurationStatus: error ? 'unavailable' :
        data?.status === 'unconfigured' ? 'unconfigured' : 'configured',
        linkedMarketplaceChannel: current?.marketplace_channel,
        linkedMarketplaceAccountId: current?.marketplace_account_id,
        linkedMarketplaceAccountName: current?.marketplace_account_name } as Account;
    }));
    setRows(resolved);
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
    const functionName = account.channel === 'MP' ? 'mercado-pago-oauth' :
      account.channel === 'Shopee' ? 'shopee-oauth' : 'mercado-livre-oauth';
    const { data, error: problem } = await supabase.functions.invoke(functionName, {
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
  async function disconnect(account: Account) {
    if (!supabase || !['MP','ML','Shopee'].includes(account.channel)) return;
    setBusy(true); setError('');
    const functionName = account.channel === 'MP' ? 'mercado-pago-oauth' :
      account.channel === 'Shopee' ? 'shopee-oauth' : 'mercado-livre-oauth';
    const { data, error: problem } = await supabase.functions.invoke(functionName, {
      body: { org: organizationId, account: account.id, action: 'disconnect' },
    });
    if (problem || data?.disconnected !== true) setError(`Não foi possível desconectar ${account.name}.`);
    else await load();
    setBusy(false);
  }
  async function configureLink(account: Account, target: Account) {
    if (!supabase || account.channel !== 'MP' || !['ML','Shopee'].includes(target.channel)) return;
    setBusy(true); setError('');
    const { error: problem } = await supabase.rpc('configure_mercado_pago_account_link', {
      requested_org: organizationId, requested_mp_account: account.id,
      requested_channel: target.channel, requested_marketplace_account: target.id,
    });
    if (problem) setError('Não foi possível vincular a conta de pedidos.');
    else { setMessage('Conta de pedidos vinculada ao Mercado Pago.'); await load(); }
    setBusy(false);
  }
  async function remove(account: Account) {
    if (!supabase || account.status === 'connected' ||
      !window.confirm(`Excluir a conta ${account.name}? Esta ação não pode ser desfeita.`)) return;
    setBusy(true); setError('');
    const { error: problem } = await supabase.rpc('delete_marketplace_account', {
      org: organizationId, provider: account.channel, account: account.id,
    });
    if (problem) setError('Não foi possível excluir a conta. Desconecte-a e verifique se existe histórico operacional.');
    else await load();
    setBusy(false);
  }
  async function saveProviderCredentials(value:{publicId:string;secret:string;approved:boolean}){
    if(!supabase)return;setBusy(true);setError('');
    const {error:problem}=await supabase.rpc('configure_provider_credentials',{org:organizationId,provider:channel,
      public_id:value.publicId,secret_value:value.secret,approved:value.approved});
    if(problem)setError('Não foi possível salvar as credenciais. Verifique os dados e tente novamente.');
    else{setMessage('Credenciais salvas no cofre seguro. Cadastre a URL de retorno exibida no provedor.');await load()}
    setBusy(false);
  }
  const selectedConfiguration=providerConfigurations.find(item=>item.channel===channel);
  return <>
    <ProviderCredentialsForm key={channel} channel={channel} configured={selectedConfiguration?.configured===true}
      onSave={saveProviderCredentials} />
    {selectedConfiguration?.redirect_uri&&<p>URL de retorno: <code>{selectedConfiguration.redirect_uri}</code></p>}
    <form onSubmit={create}>
      <label>Canal<select value={channel} onChange={event => setChannel(event.target.value as 'ML' | 'Shopee' | 'MP')}><option value="ML">Mercado Livre</option><option value="Shopee">Shopee</option><option value="MP">Mercado Pago</option></select></label>
      <label>Nome da conta<input value={name} onChange={event => setName(event.target.value)} required /></label>
      <button disabled={busy}>Adicionar conta</button>
    </form>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    <AccountList accounts={rows} onConnect={connect} onDisconnect={disconnect} onDelete={remove}
      onConfigureLink={configureLink} />
  </>;
}

export default function IntegrationsPage() {
  return <><h1>Integrações</h1><OrganizationScope>{id => <Accounts key={id} organizationId={id} />}</OrganizationScope></>;
}
