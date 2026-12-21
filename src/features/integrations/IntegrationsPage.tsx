import { useEffect, useState } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';
import { openUrl } from '@tauri-apps/plugin-opener';
import MercadoLivreWarehouseControl from './MercadoLivreWarehouseControl';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';

type Account = {
  id: string; channel: string; name: string; status: string;
  capabilities?: string[]; country?: string; contractVersion?: string; lastSyncedAt?: string; diagnostic?: string;
  payment_read_enabled?: boolean; refund_read_enabled?: boolean;
  configurationStatus?: 'configured' | 'unconfigured' | 'unavailable';
  providerApproved?: boolean;
  linkedMarketplaceChannel?: string; linkedMarketplaceAccountId?: string; linkedMarketplaceAccountName?: string;
};
const labels = new Map(Object.entries({
  disconnected: 'Desconectada', pending: 'Pendente', connected: 'Conectada', expired: 'Expirada', error: 'Erro',
}));

type ProviderChannel = 'ML'|'Shopee'|'MP';
type ProviderConfiguration = { channel: ProviderChannel; configured: boolean; approved: boolean; redirect_uri?: string };
type SyncJob = { channel:string;account_id:string;status:string;updated_at:string };

export function providerCallbackUrl(baseUrl:string|undefined,channel:ProviderChannel){
  const slug=channel==='ML'?'mercado-livre-oauth':channel==='Shopee'?'shopee-oauth':'mercado-pago-oauth';
  const projectUrl=baseUrl?.replace(/\/$/,'')||'https://hjtdappsrhbxgjzeexdd.supabase.co';
  return `${projectUrl}/functions/v1/${slug}`;
}

export function canCreateProviderAccount(configuration?:Pick<ProviderConfiguration,'configured'>){
  return configuration?.configured===true;
}

export function canAuthorizeProvider(configuration?:Pick<ProviderConfiguration,'channel'|'configured'|'approved'>){
  return configuration?.configured===true&&(configuration.channel!=='Shopee'||configuration.approved===true);
}

export function interpretConnectionStart(value:unknown):
  {kind:'connected'}|{kind:'authorize';url:string}|{kind:'error'} {
  if(value&&typeof value==='object'&&(value as {connected?:unknown}).connected===true)return{kind:'connected'};
  const url=value&&typeof value==='object'?(value as {url?:unknown}).url:null;
  return typeof url==='string'&&url.startsWith('https://')?{kind:'authorize',url}:{kind:'error'};
}

export function ProviderCredentialsForm({ channel, configured, onSave }: {
  channel: ProviderChannel; configured: boolean;
  onSave: (value: { publicId:string;secret:string }) => void|Promise<void>;
}) {
  const [publicId,setPublicId]=useState(''),[secret,setSecret]=useState('');
  const provider=channel==='ML'?'Mercado Livre':channel==='MP'?'Mercado Pago':'Shopee';
  const idLabel=channel==='Shopee'?'Partner ID':channel==='MP'?'Client ID':'Client ID (ID do aplicativo)';
  const secretLabel=channel==='Shopee'?'Partner Key':channel==='MP'?'Client Secret':'Client Secret (chave secreta)';
  async function submit(event:React.FormEvent){event.preventDefault();await onSave({publicId:publicId.trim(),secret});
    setSecret('');}
  return <form className="provider-credentials" onSubmit={submit}>
    <h2>Credenciais do {provider}</h2>
    <p>{configured?'Credenciais configuradas. Preencha novamente apenas para substituí-las.':'Configure as credenciais do aplicativo do provedor.'}</p>
    {channel==='MP'&&<p>O Mercado Pago exige uma aplicação separada da aplicação do Mercado Livre.</p>}
    <label>{idLabel}<input value={publicId} onChange={event=>setPublicId(event.target.value)} autoComplete="off" required /></label>
    <label>{secretLabel}<input type="password" value={secret} onChange={event=>setSecret(event.target.value)}
      autoComplete="new-password" minLength={8} required /></label>
    <button>Salvar credenciais do {provider}</button>
  </form>;
}

export function ShopeeApprovalControl({configured,approved,onSave}:{
  configured:boolean;approved:boolean;onSave:(approved:boolean)=>void|Promise<void>;
}){
  const[value,setValue]=useState(approved);
  return <form className="provider-approval" onSubmit={async event=>{event.preventDefault();await onSave(value)}}>
    <h3>Aprovação oficial da Shopee</h3>
    <label><input type="checkbox" checked={value} disabled={!configured}
      onChange={event=>setValue(event.target.checked)} /> Minha aplicação foi aprovada oficialmente pela Shopee</label>
    <p>Esta confirmação libera o login somente depois da aprovação no Shopee Open Platform.</p>
    <button disabled={!configured||value===approved}>Salvar situação da aprovação</button>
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
  const diagnostic = account.channel === 'Shopee' && account.configurationStatus === 'configured' &&
    account.providerApproved === false
    ? 'Credenciais salvas. Aguarde a aprovação oficial da aplicação na Shopee.'
    : account.diagnostic ?? (account.status === 'connected' ? 'Conexão pronta para sincronizar.' : 'Conexão indisponível.');
  return <div>
    <p>{diagnostic}</p>
    <p>Escopos: {account.capabilities?.length ? account.capabilities.join(', ') : 'nenhum escopo ativo'}</p>
    <p>Contrato: {account.country ?? 'BR'} · {account.contractVersion ?? (account.channel === 'Shopee' ? 'v2' : 'v1')}</p>
    <p>Última sincronização: {account.lastSyncedAt ? new Intl.DateTimeFormat('pt-BR', {
      dateStyle: 'short', timeStyle: 'short', timeZone: 'America/Sao_Paulo',
    }).format(new Date(account.lastSyncedAt)) : 'ainda não sincronizada'}</p>
    {account.channel === 'Shopee' && account.configurationStatus !== 'configured' &&
      <p>Operações de escrita permanecem desativadas até aprovação oficial, credenciais e escopos explícitos.</p>}
  </div>;
}

export function AccountList({ organizationId,accounts, onConnect, onDisconnect, onDelete, onConfigureLink }: {
  organizationId?:string;
  accounts: Account[]; onConnect?: (account: Account) => void; onDisconnect?: (account: Account) => void;
  onDelete?: (account: Account) => void;
  onConfigureLink?: (account: Account, target: Account) => void;
}) {
  const targets = accounts.filter(account => account.channel === 'ML' || account.channel === 'Shopee');
  return <Surface title="Contas conectadas" description="Gerencie autorizações, depósitos e o estado de cada canal.">
    {!accounts.length?<p>Nenhuma conta vinculada.</p>:<ul className="integration-list">{accounts.map(account => {
    const connectionReady = canAuthorizeProvider({channel:account.channel as ProviderChannel,
      configured:account.configurationStatus==='configured',approved:account.providerApproved===true});
    const connectionTitle = account.configurationStatus !== 'configured'
      ? `Configure as credenciais do ${account.channel === 'ML' ? 'Mercado Livre' : account.channel === 'MP' ? 'Mercado Pago' : 'Shopee'}`
      : account.channel === 'Shopee' && account.providerApproved !== true
        ? 'Disponível após a aprovação oficial da aplicação na Shopee'
        : undefined;
    return <li className="integration-card" key={account.channel + account.id}>
    <div className="integration-card-heading"><strong>{account.name}</strong><span className="status-badge neutral">{account.channel}</span><span className={`status-badge ${account.status === 'connected' ? 'success' : account.status === 'error' || account.status === 'expired' ? 'critical' : 'warning'}`}>{labels.get(account.status) ?? 'Estado desconhecido'}</span></div>
    <IntegrationDetails account={account} />
    {organizationId&&account.channel==='ML'&&account.status==='connected'&&
      <MercadoLivreWarehouseControl organizationId={organizationId} accountId={account.id} />}
    {account.channel === 'ML' && onConnect && <button disabled={!connectionReady}
      title={connectionTitle}
      onClick={() => onConnect(account)}>
      {account.status === 'connected' ? 'Reconectar Mercado Livre' : 'Conectar Mercado Livre'}
    </button>}
    {account.channel === 'ML' && account.status === 'connected' && onDisconnect &&
      <button onClick={() => onDisconnect(account)}>Desconectar Mercado Livre</button>}
    {account.channel === 'Shopee' && account.status !== 'connected' && onConnect &&
      <button disabled={!connectionReady}
        title={connectionTitle}
        onClick={() => onConnect(account)}>Conectar Shopee</button>}
    {account.channel === 'Shopee' && account.status === 'connected' && onConnect && onDisconnect && <>
      <button disabled={!connectionReady} title={connectionTitle} onClick={() => onConnect(account)}>Reconectar Shopee</button>
      <button onClick={() => onDisconnect(account)}>Desconectar Shopee</button>
    </>}
    {account.channel === 'MP' && <div>
      <span>Pagamentos: {account.payment_read_enabled ? 'ativo' : 'desativado'}</span>{' · '}
      <span>Reembolsos: {account.refund_read_enabled ? 'ativo' : 'desativado'}</span>
      {account.configurationStatus === 'unconfigured' &&
        <p>Configure o Client ID e o Client Secret do Mercado Pago acima.</p>}
      {account.configurationStatus === 'unavailable' &&
        <p>Não foi possível verificar a configuração do Mercado Pago.</p>}
      {account.status !== 'connected' && onConnect &&
        <button disabled={!connectionReady} title={connectionTitle} onClick={() => onConnect(account)}>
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
  </li>})}</ul>}</Surface>;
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
    const providerResult = await client.rpc('get_provider_configuration',{org:organizationId});
    if(providerResult.error)throw providerResult.error;
    const configurations=(providerResult.data??[]) as ProviderConfiguration[];
    setProviderConfigurations(configurations);
    const accounts = await fetchAllPages<Account>((from, to) => client.from('marketplace_accounts')
      .select('id,channel,name,status,capabilities,payment_read_enabled,refund_read_enabled')
      .eq('organization_id', organizationId).order('channel').order('id').range(from, to));
    const syncJobs = (await Promise.all(accounts.map(async account => {
      const {data,error} = await client.from('sync_jobs').select('channel,account_id,status,updated_at')
        .eq('organization_id',organizationId).eq('channel',account.channel).eq('account_id',account.id)
        .order('updated_at',{ascending:false}).order('id').limit(1);
      if(error)throw error;
      return data?.[0] as SyncJob|undefined;
    }))).filter((job):job is SyncJob=>Boolean(job));
    const lastSync = new Map<string,{status:string;updated_at:string}>();
    for (const job of syncJobs) if (!lastSync.has(`${job.channel}:${job.account_id}`))
      lastSync.set(`${job.channel}:${job.account_id}`,job);
    const resolved = await Promise.all(accounts.map(async account => {
      const sync = lastSync.get(`${account.channel}:${account.id}`);
      const registry=configurations.find(item=>item.channel===account.channel);
      const configurationStatus:Account['configurationStatus']=registry?.configured?'configured':'unconfigured';
      if(account.channel==='Shopee'){const {data,error}=await client.functions.invoke('shopee-oauth',{body:{org:organizationId,
        account:account.id,action:'status'}});return {...account,country:'BR',contractVersion:'v2',lastSyncedAt:sync?.updated_at,
        configurationStatus,providerApproved:registry?.approved===true,
        diagnostic:error?'Não foi possível verificar a conexão da Shopee. Tente novamente.':!registry?.configured
          ?'Configure o Partner ID e a Partner Key da Shopee acima.':!registry.approved
            ?'Credenciais salvas. Aguarde a aprovação oficial da aplicação na Shopee.'
            :data?.approved||account.status==='connected'
              ?(sync?.status==='dead_letter'?'Sincronização requer atenção':'Integração Shopee aprovada e configurada')
              :'Autorize a loja para iniciar a sincronização.'} as Account}
      if(account.channel==='ML'){const {data,error}=await client.functions.invoke('mercado-livre-oauth',{body:{org:organizationId,
        account:account.id,action:'status'}});
        return {...account,country:'BR',contractVersion:'v1',lastSyncedAt:sync?.updated_at,configurationStatus,
          providerApproved:registry?.approved===true,
          diagnostic:configurationStatus==='unconfigured'?'Configure o ID do aplicativo e a chave secreta do Mercado Livre acima.':error
            ?'Não foi possível verificar a conexão do Mercado Livre. Tente novamente.':account.status==='connected'||data?.connected===true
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
      return { ...account, configurationStatus, providerApproved:registry?.approved===true,
        diagnostic:error?'Não foi possível verificar a conexão do Mercado Pago. Tente novamente.':
          data?.status==='unconfigured'?'Configure o Client ID e o Client Secret do Mercado Pago acima.':undefined,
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
    if(account.configurationStatus!=='configured'){
      setError('Salve primeiro as credenciais da aplicação deste provedor.');return;
    }
    if(account.channel==='Shopee'&&account.providerApproved!==true){
      setError('A conexão da Shopee será liberada após a aprovação oficial da aplicação.');return;
    }
    setBusy(true); setError('');
    const functionName = account.channel === 'MP' ? 'mercado-pago-oauth' :
      account.channel === 'Shopee' ? 'shopee-oauth' : 'mercado-livre-oauth';
    const { data, error: problem } = await supabase.functions.invoke(functionName, {
      body: { org: organizationId, account: account.id, action: 'start' },
    });
    const result=problem?{kind:'error' as const}:interpretConnectionStart(data);
    if(result.kind==='error')setError('Não foi possível iniciar a conexão.');
    else if(result.kind==='connected'){
      setMessage('Mercado Pago conectado com segurança à conta da aplicação.');
      await load();
    }else{
      await openUrl(result.url);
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
  async function saveProviderCredentials(value:{publicId:string;secret:string}){
    if(!supabase)return;setBusy(true);setError('');
    const {error:problem}=await supabase.rpc('configure_provider_credentials',{org:organizationId,provider:channel,
      public_id:value.publicId,secret_value:value.secret,
      approved:channel!=='Shopee'});
    if(problem)setError('Não foi possível salvar as credenciais. Verifique os dados e tente novamente.');
    else{setMessage('Credenciais salvas no cofre seguro. Cadastre a URL de retorno exibida no provedor.');await load()}
    setBusy(false);
  }
  async function saveShopeeApproval(approved:boolean){
    if(!supabase)return;setBusy(true);setError('');
    const{error:problem}=await supabase.rpc('set_shopee_provider_approval',{org:organizationId,requested_approved:approved});
    if(problem)setError('Não foi possível atualizar a aprovação da Shopee.');
    else{setMessage(approved?'Aprovação da Shopee confirmada. Agora você pode autorizar a loja.':
      'A autorização da Shopee foi bloqueada até uma nova confirmação.');await load()}
    setBusy(false);
  }
  const selectedConfiguration=providerConfigurations.find(item=>item.channel===channel);
  const providerName=channel==='ML'?'Mercado Livre':channel==='MP'?'Mercado Pago':'Shopee';
  const providerConfigured=canCreateProviderAccount(selectedConfiguration);
  const callbackUrl=providerCallbackUrl(import.meta.env.VITE_SUPABASE_URL,channel);
  return <div className="workspace-stack">
    <Surface title="1. Escolha o provedor" description="Selecione o canal que deseja configurar.">
      <label>Provedor<select value={channel} onChange={event => setChannel(event.target.value as ProviderChannel)}>
        <option value="ML">Mercado Livre</option><option value="Shopee">Shopee</option><option value="MP">Mercado Pago</option>
      </select></label>
    </Surface>
    <Surface title="2. Configure a aplicação" description="Salve as credenciais e cadastre a URL de retorno no provedor.">
      <ProviderCredentialsForm key={channel} channel={channel} configured={selectedConfiguration?.configured===true}
        onSave={saveProviderCredentials} />
      <p>URL de retorno para cadastrar no provedor: <code>{selectedConfiguration?.redirect_uri??callbackUrl}</code></p>
    {channel==='Shopee'&&<ShopeeApprovalControl key={`approval-${selectedConfiguration?.approved}`}
      configured={providerConfigured} approved={selectedConfiguration?.approved===true} onSave={saveShopeeApproval} />}
    </Surface>
    <Surface title={`3. Adicione a conta do ${providerName}`} description="Depois de adicionar, autorize o acesso usando sua conta do provedor.">
      <form onSubmit={create}>
      {!selectedConfiguration?.configured&&<p>Salve as credenciais acima para liberar esta etapa.</p>}
      {channel==='Shopee'&&selectedConfiguration?.configured&&!selectedConfiguration.approved&&
        <p>Marque a aprovação somente depois que a aplicação tiver sido aprovada oficialmente pela Shopee.</p>}
      <label>Nome da conta<input value={name} onChange={event=>setName(event.target.value)} required disabled={!providerConfigured} /></label>
      <button disabled={busy||!providerConfigured}>Adicionar conta</button>
      </form>
    {error && <p role="alert">{error}</p>}
    {message && <p role="status">{message}</p>}
    </Surface>
    <AccountList organizationId={organizationId} accounts={rows} onConnect={connect} onDisconnect={disconnect} onDelete={remove}
      onConfigureLink={configureLink} />
  </div>;
}

export default function IntegrationsPage() {
  return <div className="operational-page"><PageHeader eyebrow="Administração" title="Integrações"
    description="Conecte marketplaces e acompanhe as autorizações em um fluxo guiado."/>
    <OrganizationScope>{id => <Accounts key={id} organizationId={id} />}</OrganizationScope></div>;
}
