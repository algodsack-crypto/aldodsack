import { useEffect, useId, useState } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';

type ListingKey = {
  organization_id: string;
  channel: string;
  account_id: string;
  external_listing_id: string;
  external_variation_id: string | null;
};
type Listing = ListingKey & {
  account_name: string;
  title: string;
  price: number;
  status: string;
  variation_id: string | null;
  sku: string | null;
  available: number | null;
};
type Variation = { organization_id: string; id: string; sku: string; product?:string };
type CatalogVariation={organization_id:string;variation_id:string;sku:string;produto:string};
export type MappingSuggestion = { id: string; external_listing_id: string; external_title: string; suggested_variation_id: string | null;
  suggested_sku: string | null; candidate_variation_ids?: string[]; match_kind: string; confidence_bps: number; reason: string; status: string };
type MappingResolution={suggestion_id:string;chosen_variation_id:string|null};

export function MappingSuggestionPanel({ suggestions, variations=[], onResolve }: { suggestions: MappingSuggestion[]; variations?:Variation[]; onResolve: (resolutions:MappingResolution[]) => Promise<{ affected: number }> }) {
  const [selected, setSelected] = useState<string[]>([]); const [reviewing, setReviewing] = useState(false); const [confirmed, setConfirmed] = useState(false);
  const [chosen,setChosen]=useState<Record<string,string>>({}); const selectedConflicts=suggestions.filter(item=>selected.includes(item.id)&&item.status==='conflict');
  if (!suggestions.length) return <p>Nenhuma sugestão pendente.</p>;
  return <div>{suggestions.map(item => <label key={item.id}>
    <input type="checkbox" aria-label={`Selecionar sugestão ${item.external_listing_id}`} checked={selected.includes(item.id)}
      onChange={event => setSelected(current => event.target.checked ? [...current, item.id] : current.filter(id => id !== item.id))} />
    {item.external_title} · {item.suggested_sku ?? 'Conflito'} · <span>{Math.round(item.confidence_bps / 100)}%</span> · <span>{item.reason}</span>
  </label>)}<button disabled={!selected.length} onClick={() => setReviewing(true)}>Revisar {selected.length} vínculos</button>
    {reviewing && <div>{selectedConflicts.map(conflict=><label key={conflict.id}>SKU escolhido para {conflict.external_listing_id}<select value={chosen[conflict.id]??''} onChange={e=>setChosen(current=>({...current,[conflict.id]:e.target.value}))}><option value="">Selecione</option>
      {(conflict.candidate_variation_ids??[]).map(id=><option key={id} value={id}>{variations.find(v=>v.id===id)?.sku??id}</option>)}</select></label>)}
      <p>{selected.length} vínculos serão resolvidos</p><label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />Confirmo a resolução de {selected.length} vínculos</label>
      <button disabled={!confirmed||selectedConflicts.some(item=>!chosen[item.id])} onClick={() => void onResolve(selected.map(id=>({suggestion_id:id,chosen_variation_id:chosen[id]??null})))}>Confirmar vínculos</button></div>}</div>;
}

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const channels: Record<string, string> = { ML: 'Mercado Livre', Shopee: 'Shopee' };
const statuses: Record<string, string> = {
  active: 'Ativo', paused: 'Pausado', inactive: 'Inativo', closed: 'Encerrado', draft: 'Rascunho',
};
const normalizeSearch = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase('pt-BR');

function ListingLink({ listing, variations, onSaved }: {
  listing: Listing;
  variations: Variation[];
  onSaved: () => void;
}) {
  const [variationId, setVariationId] = useState('');
  const [variationSearch,setVariationSearch]=useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const optionsId=useId();
  const optionLabel=(variation:Variation)=>`${variation.product??'Produto'} · ${variation.sku}`;

  const linkedVariation = listing.variation_id;
  async function save() {
    const { organization_id, channel, account_id, external_listing_id, external_variation_id } = listing;
    if (!supabase || external_variation_id === null || !(linkedVariation || variationId) || saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await supabase.rpc('set_listing_mapping', { org_id: organization_id, provider: channel,
        marketplace_account_id: account_id, listing_id: external_listing_id, external_variation: external_variation_id,
        internal_variation: linkedVariation ? null : variationId, reason: linkedVariation ? 'Desvinculação manual' : 'Vínculo manual' });
      if (result.error?.code === '23505') { setError('Esta variação do anúncio já está vinculada.'); return; }
      if (result.error) throw result.error;
      onSaved();
    } catch {
      setError(linkedVariation
        ? 'Não foi possível desvincular a variação do anúncio. Confira suas permissões e se o vínculo ainda existe.'
        : 'Não foi possível vincular a variação do anúncio.');
    } finally {
      setSaving(false);
    }
  }

  return <div className="mapping-link">
    <span>{listing.sku ?? 'Sem vínculo'}</span>{' '}
    {linkedVariation ? (
      <button disabled={saving} onClick={() => void save()}>Desvincular</button>
    ) : listing.external_variation_id !== null && variations.length > 0 && <>
      <input type="search" role="combobox" aria-label="Produto ou SKU para vínculo" list={optionsId}
        value={variationSearch} disabled={saving} placeholder="Digite produto ou SKU" autoComplete="off"
        onChange={event=>{const value=event.target.value;setVariationSearch(value);
          const normalized=value.trim().toLocaleLowerCase('pt-BR');
          setVariationId(variations.find(variation=>optionLabel(variation).toLocaleLowerCase('pt-BR')===normalized||
            variation.sku.toLocaleLowerCase('pt-BR')===normalized)?.id??'');
        }} />
      <datalist id={optionsId}>{variations.map(variation=><option key={variation.id} value={optionLabel(variation)} />)}</datalist>{' '}
      <button disabled={!variationId || saving} onClick={() => void save()}>Vincular</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </div>;
}

export default function MappingPage() {
  return <div className="operational-page">
    <PageHeader eyebrow="Canais" title="Vínculos de anúncios"
      description="Associe anúncios dos marketplaces aos SKUs do catálogo central." />
    <OrganizationScope>{organizationId =>
      <OrganizationMappings key={organizationId} organizationId={organizationId} />
    }</OrganizationScope>
  </div>;
}

function OrganizationMappings({ organizationId }: { organizationId: string }) {
  const [listings, setListings] = useState<Listing[]>([]);
  const [variations, setVariations] = useState<Variation[]>([]);
  const [suggestions,setSuggestions]=useState<MappingSuggestion[]>([]);
  const [message, setMessage] = useState('Carregando anúncios…');
  const [revision, setRevision] = useState(0);
  const [search, setSearch] = useState('');

  useEffect(() => {
    let active = true;
    const client = supabase;
    async function load() {
      try {
        if (!client) throw new Error();
        const [rows, catalog, suggestionRows, conflicts] = await Promise.all([
          fetchAllPages<Listing>((from, to) => client.from('listing_stock').select('*')
            .eq('organization_id', organizationId).order('channel').order('account_id')
            .order('external_listing_id').order('external_variation_id').range(from, to)),
          fetchAllPages<CatalogVariation>((from, to) => client.from('catalog_items')
            .select('organization_id,variation_id,sku,produto').eq('organization_id', organizationId)
            .order('produto').order('sku').range(from, to)),
          fetchAllPages<Record<string,unknown>>((from,to)=>client.from('listing_mapping_suggestions').select('*').eq('organization_id',organizationId).order('created_at').range(from,to)),
          fetchAllPages<Record<string,unknown>>((from,to)=>client.from('mapping_conflicts').select('*').eq('organization_id',organizationId).eq('status','open').order('external_listing_id').range(from,to)),
        ]);
        if (active) {
          setListings(rows);
          const catalogVariations=catalog.map(item=>({organization_id:item.organization_id,id:item.variation_id,
            sku:item.sku,product:item.produto}));
          setVariations(catalogVariations);
          setSuggestions(suggestionRows.filter(row=>['suggested','conflict'].includes(String(row.status))).map(row=>{const conflict=conflicts.find(item=>item.external_listing_id===row.external_listing_id&&item.external_variation_id===row.external_variation_id);
            return {...row,external_title:rows.find(item=>item.external_listing_id===row.external_listing_id)?.title??String(row.external_listing_id),suggested_sku:catalogVariations.find(item=>item.id===row.suggested_variation_id)?.sku??null,candidate_variation_ids:conflict?.candidate_variation_ids??[]} as MappingSuggestion;}));
          setMessage(rows.length ? '' : 'Nenhum anúncio encontrado.');
        }
      } catch {
        if (active) setMessage('Não foi possível carregar os anúncios.');
      }
    }
    void load();
    return () => { active = false; };
  }, [organizationId, revision]);

  if (message) return <p role="status">{message}</p>;
  const searchTerms=normalizeSearch(search).trim().split(/\s+/).filter(Boolean);
  const filteredListings=listings.filter(listing=>{
    const product=variations.find(variation=>variation.id===listing.variation_id)?.product??'';
    const searchable=normalizeSearch([listing.sku,product,listing.title,listing.external_listing_id,
      listing.external_variation_id].filter(Boolean).join(' '));
    return searchTerms.every(term=>searchable.includes(term));
  });
  return <div className="workspace-stack"><Surface title="Sugestões e conflitos" description="Revise associações sugeridas antes de aplicá-las.">
    <MappingSuggestionPanel suggestions={suggestions} variations={variations} onResolve={async(resolutions)=>{if(!supabase)throw new Error();const result=await supabase.rpc('resolve_listing_mappings',{org_id:organizationId,resolutions,decision:'map'});if(result.error)throw result.error;setRevision(value=>value+1);return result.data as {affected:number};}}/>
  </Surface><Surface title="Anúncios vinculados" description="Pesquise e associe cada anúncio ao SKU central.">
    <div className="table-controls toolbar"><label>Pesquisar vínculos
      <input type="search" value={search} onChange={event=>setSearch(event.target.value)}
        placeholder="Digite SKU, nome, ID externo ou anúncio" />
    </label></div>
    {!filteredListings.length&&<p role="status">Nenhum vínculo encontrado para esta busca.</p>}
    <div className="table-scroll"><table className="mapping-table" style={{width:'100%',minWidth:0,tableLayout:'fixed'}}>
      <colgroup>{['7%','6%','34%','11%','8%','7%','7%','15%','5%'].map((width,index)=><col key={index} style={{width}} />)}</colgroup>
      <thead><tr><th>Canal</th><th>Conta</th><th>Anúncio</th><th>ID externo</th><th>Variação externa</th>
        <th>Preço</th><th>Situação</th><th>SKU</th><th>Disponível</th></tr></thead>
      <tbody>{filteredListings.map(listing => <tr key={JSON.stringify([
        listing.organization_id, listing.channel, listing.account_id, listing.external_listing_id,
        listing.external_variation_id,
      ])}>
        <td>{channels[listing.channel]}</td><td>{listing.account_name}</td><td>{listing.title}</td>
        <td>{listing.external_listing_id}</td><td>{listing.external_variation_id || '—'}</td>
        <td>{currency.format(listing.price)}</td><td>{statuses[listing.status] ?? listing.status}</td>
        <td><ListingLink listing={listing} variations={variations}
          onSaved={() => { setMessage('Carregando anúncios…'); setRevision(current => current + 1); }} /></td>
        <td>{listing.available ?? '—'}</td>
      </tr>)}</tbody>
    </table></div></Surface></div>;
}
