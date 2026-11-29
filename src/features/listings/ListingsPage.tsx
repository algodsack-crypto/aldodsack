import { useEffect, useMemo, useState } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';

export type Listing = {
  organization_id: string; channel: 'ML' | 'Shopee'; account_id: string; account_name: string;
  external_listing_id: string; external_variation_id: string; title: string; price: number;
  status: string; variation_id: string | null; sku: string | null; available: number | null;
};
type CommandKind = 'price' | 'status';
type CommandPayload = { price: number } | { status: 'active' | 'paused' };
type RequestCommand = (listing: Listing, kind: CommandKind, payload: CommandPayload) => Promise<void>;
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const commandAttempts=new Map<string,string>();

export function isValidPrice(value:string){return /^\d+(?:\.\d{1,2})?$/.test(value)&&Number.isFinite(Number(value));}

export function filterListings(items: Listing[], query: string, channel: string, status: string) {
  const normalized = query.trim().toLocaleLowerCase('pt-BR');
  return items.filter(item => (!channel || item.channel === channel) && (!status || item.status === status)
    && (!normalized || [item.title,item.external_listing_id,item.sku ?? '',item.account_name]
      .some(value => value.toLocaleLowerCase('pt-BR').includes(normalized))));
}

export function ListingTable({ listings, requestCommand }: { listings: Listing[]; requestCommand: RequestCommand }) {
  const [prices,setPrices]=useState<Record<string,string>>({}); const [pending,setPending]=useState(''); const [notice,setNotice]=useState('');
  const keyOf=(item:Listing)=>[item.channel,item.account_id,item.external_listing_id,item.external_variation_id].join(':');
  async function send(item:Listing,kind:CommandKind,payload:CommandPayload) {
    const key=keyOf(item); setPending(key); setNotice('');
    try { await requestCommand(item,kind,payload); setNotice(`Alteração de ${item.title} entrou na fila para confirmação pelo canal.`); }
    catch { setNotice(`Não foi possível solicitar a alteração de ${item.title}.`); } finally { setPending(''); }
  }
  if(!listings.length)return <p>Nenhum anúncio encontrado.</p>;
  return <>{notice&&<p role="status">{notice}</p>}<div className="table-scroll"><table><thead><tr>
    <th>Canal</th><th>Anúncio</th><th>SKU</th><th>Disponível</th><th>Preço confirmado</th><th>Status</th><th>Alterações</th>
  </tr></thead><tbody>{listings.map(item=>{const key=keyOf(item);const value=prices[key]??item.price.toFixed(2);const busy=pending===key;
    return <tr key={key}><td>{item.channel}</td><td>{item.title}<small>{item.external_listing_id}</small></td>
      <td>{item.sku??'Sem vínculo'}</td><td>{item.available??'—'}</td><td>{money.format(item.price)}</td>
      <td>{item.status==='active'?'Ativo':item.status==='paused'?'Pausado':item.status}</td><td><div className="inline-actions">
      <input aria-label={`Novo preço de ${item.title}`} type="number" min="0" step="0.01" value={value} disabled={busy}
        onChange={event=>setPrices(current=>({...current,[key]:event.target.value}))}/>
      <button disabled={busy||!isValidPrice(value)} aria-label={`Solicitar preço de ${item.title}`}
        onClick={()=>void send(item,'price',{price:Number(value)})}>Preço</button>
      <button disabled={busy} aria-label={`${item.status==='active'?'Pausar':'Ativar'} ${item.title}`}
        onClick={()=>void send(item,'status',{status:item.status==='active'?'paused':'active'})}>{item.status==='active'?'Pausar':'Ativar'}</button>
      </div></td></tr>;})}</tbody></table></div></>;
}

function OrganizationListings({organizationId}:{organizationId:string}) {
  const [listings,setListings]=useState<Listing[]>([]);const [loading,setLoading]=useState(true);
  const [query,setQuery]=useState('');const [channel,setChannel]=useState('');const [status,setStatus]=useState('');
  useEffect(()=>{let active=true;setLoading(true);void(async()=>{try{const client=supabase;if(!client)throw new Error();
    const data=await fetchAllPages<Listing>((from,to)=>client.from('listing_stock').select('*').eq('organization_id',organizationId)
      .order('title').order('channel').order('account_id').order('external_listing_id').order('external_variation_id').range(from,to));
    if(active)setListings(data);}catch{if(active)setListings([]);}finally{if(active)setLoading(false);}})();return()=>{active=false;};},[organizationId]);
  const visible=useMemo(()=>filterListings(listings,query,channel,status),[listings,query,channel,status]);
  const requestCommand:RequestCommand=async(item,kind,payload)=>{if(!supabase)throw new Error();
    const signature=JSON.stringify([item.organization_id,item.channel,item.account_id,item.external_listing_id,item.external_variation_id,kind,payload]);
    const commandKey=commandAttempts.get(signature)??crypto.randomUUID();commandAttempts.set(signature,commandKey);
    const{error}=await supabase.rpc('request_listing_command',{
    org_id:item.organization_id,provider:item.channel,marketplace_account_id:item.account_id,listing_id:item.external_listing_id,
    variation_id:item.external_variation_id,command_kind:kind,command_payload:payload,command_key:commandKey,});if(error)throw error;
    commandAttempts.delete(signature);};
  if(loading)return <p role="status">Carregando anúncios…</p>;
  return <><div className="filters"><label>Buscar<input value={query} onChange={e=>setQuery(e.target.value)}/></label>
    <label>Canal<select value={channel} onChange={e=>setChannel(e.target.value)}><option value="">Todos</option><option>ML</option><option>Shopee</option></select></label>
    <label>Status<select value={status} onChange={e=>setStatus(e.target.value)}><option value="">Todos</option><option value="active">Ativo</option><option value="paused">Pausado</option></select></label></div>
    <ListingTable listings={visible} requestCommand={requestCommand}/></>;
}
export default function ListingsPage(){return <section><h1>Anúncios e preços</h1><p>Alterações ficam auditadas e só aparecem como confirmadas após retorno do canal.</p>
  <OrganizationScope>{organizationId=><OrganizationListings key={organizationId} organizationId={organizationId}/>}</OrganizationScope></section>;}
