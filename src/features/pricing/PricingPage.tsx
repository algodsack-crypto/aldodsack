import { useEffect, useState } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';

export type PriceItem = { variation_id: string; sku: string; price_minor: number; minimum_price_minor: number; cost_minor: number };
type Preview = { token: string; hash: string; expires_at: string; affected: number; items: { variation_id: string; price_minor: number; profit_minor: number }[] };
type PreviewFn = (organizationId: string, changes: Record<string, unknown>[]) => Promise<Preview>;
type ApplyFn = (organizationId: string, token: string, hash: string) => Promise<{ affected: number }>;

function minor(value: string) {
  const normalized = value.trim().replace(',', '.');
  return /^\d+(?:\.\d{1,2})?$/.test(normalized) ? Math.round(Number(normalized) * 100) : null;
}

export function PricingEditor({ organizationId, items, previewChanges, applyChanges }: {
  organizationId: string; items: PriceItem[]; previewChanges: PreviewFn; applyChanges: ApplyFn;
}) {
  const [values, setValues] = useState(() => Object.fromEntries(items.map(item => [item.variation_id, (item.price_minor / 100).toFixed(2).replace('.', ',')])));
  const [preview, setPreview] = useState<Preview | null>(null); const [confirmed, setConfirmed] = useState(false);
  const [message, setMessage] = useState(''); const [error, setError] = useState('');
  async function previewNow() {
    const changes = items.map(item => ({ ...item, channel: 'central', price_minor: minor(values[item.variation_id]) }));
    if (changes.some((change, index) => change.price_minor === null || change.price_minor! < items[index].minimum_price_minor)) {
      setError('Informe valores válidos acima do preço mínimo.'); return;
    }
    setError(''); setConfirmed(false); setPreview(await previewChanges(organizationId, changes));
  }
  async function applyNow() {
    if (!preview || !confirmed) return;
    const result = await applyChanges(organizationId, preview.token, preview.hash);
    setMessage(`${result.affected} preços enviados com histórico imutável.`); setPreview(null); setConfirmed(false);
  }
  return <Surface title="Precificação central" description="Revise os valores e confirme as alterações antes do envio.">{error && <p role="alert">{error}</p>}{message && <p role="status">{message}</p>}
    {items.map(item => <label key={item.variation_id}>Novo preço de {item.sku}
      <input aria-label={`Novo preço de ${item.sku}`} value={values[item.variation_id]} onChange={event => setValues(current => ({ ...current, [item.variation_id]: event.target.value }))} />
      <small>Mínimo: R$ {(item.minimum_price_minor / 100).toFixed(2).replace('.', ',')}</small>
    </label>)}
    {!!items.length && <button onClick={() => void previewNow()}>Pré-visualizar {items.length} {items.length === 1 ? 'preço' : 'preços'}</button>}
    {preview && <div><p>{preview.affected} registros afetados</p>
      {preview.items.map(item => <p key={item.variation_id}>Lucro previsto: R$ {(item.profit_minor / 100).toFixed(2).replace('.', ',')}</p>)}
      <label><input type="checkbox" checked={confirmed} onChange={event => setConfirmed(event.target.checked)} />
        Confirmo a alteração de {preview.affected} preços</label>
      <button disabled={!confirmed} onClick={() => void applyNow()}>Aplicar preços</button></div>}
  </Surface>;
}

function OrganizationPricing({ organizationId }: { organizationId: string }) {
  const [items,setItems]=useState<PriceItem[]>([]); const [message,setMessage]=useState('Carregando preços…');
  useEffect(()=>{let active=true;const client=supabase;void(async()=>{try{if(!client)throw new Error();
    const [catalog,settings]=await Promise.all([
      fetchAllPages<Record<string,unknown>>((from,to)=>client.from('catalog_items').select('organization_id,variation_id,sku,custo_centavos').eq('organization_id',organizationId).order('sku').range(from,to)),
      fetchAllPages<Record<string,unknown>>((from,to)=>client.from('price_settings').select('*').eq('organization_id',organizationId).eq('channel','central').order('variation_id').range(from,to)),
    ]); const byVariation=new Map(settings.map(row=>[String(row.variation_id),row]));
    const loaded=catalog.map(row=>{const setting=byVariation.get(String(row.variation_id));const cost=Number(setting?.cost_minor??row.custo_centavos??0);
      return {variation_id:String(row.variation_id),sku:String(row.sku),price_minor:Number(setting?.price_minor??cost),minimum_price_minor:Number(setting?.minimum_price_minor??0),cost_minor:cost};});
    if(active){setItems(loaded);setMessage(loaded.length?'':'Nenhum SKU disponível para precificação.');}
  }catch{if(active)setMessage('Não foi possível carregar os preços.');}})();return()=>{active=false;};},[organizationId]);
  const previewChanges: PreviewFn = async (org, changes) => {
    if (!supabase) throw new Error(); const { data, error } = await supabase.rpc('preview_price_change', { org_id: org, changes });
    if (error) throw error; return data as Preview;
  };
  const applyChanges: ApplyFn = async (org, token, hash) => {
    if (!supabase) throw new Error(); const { data, error } = await supabase.rpc('apply_price_change', { org_id: org, preview_token: token, preview_hash: hash });
    if (error) throw error; return data as { affected: number };
  };
  if(message)return <p role="status">{message}</p>;
  return <PricingEditor organizationId={organizationId} items={items} previewChanges={previewChanges} applyChanges={applyChanges} />;
}

export default function PricingPage() { return <div className="operational-page"><PageHeader eyebrow="Canais" title="Preços"
  description="Valores em centavos, taxas em pontos-base e histórico imutável."/>
  <OrganizationScope>{organizationId => <OrganizationPricing organizationId={organizationId} />}</OrganizationScope></div>; }
