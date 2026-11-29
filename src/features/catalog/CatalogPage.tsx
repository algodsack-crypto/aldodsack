import { useEffect, useState, type FormEvent } from 'react';
import { supabase } from '../../lib/supabase';
import { fetchAllPages } from '../../lib/fetchAllPages';
import OrganizationScope from '../organizations/OrganizationScope';

export default function CatalogPage() {
  const [saving, setSaving] = useState(false);
  return <section><h1>Cadastro de SKU</h1>
    <OrganizationScope disabled={saving}>{org =>
      <SkuForm key={org} org={org} saving={saving} setSaving={setSaving} />
    }</OrganizationScope>
  </section>;
}

function SkuForm({ org, saving, setSaving }: {
  org: string; saving: boolean; setSaving: (value: boolean) => void;
}) {
  const [products, setProducts] = useState<{ id: string; name: string }[]>([]);
  const [product, setProduct] = useState('');
  const [sku, setSku] = useState('');
  const [message, setMessage] = useState('Carregando produtos…');
  useEffect(() => {
    let active = true;
    const client = supabase;
    if (!client) return;
    fetchAllPages<{ id: string; name: string }>((from, to) =>
      client.from('products').select('id,name').eq('organization_id', org)
        .order('name').order('id').range(from, to)).then(rows => {
      if (!active) return;
      setProducts(rows);
      setMessage(rows.length ? '' : 'Nenhum produto disponível.');
    }).catch(() => { if (active) setMessage('Não foi possível carregar os produtos.'); });
    return () => { active = false; };
  }, [org]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!supabase || saving || !sku.trim() || !product) return;
    setSaving(true);
    try {
      const { error } = await supabase.from('variations').insert({
        organization_id: org, product_id: product, sku: sku.trim(),
      });
      if (error) throw error;
      setSku('');
      setMessage('SKU cadastrado.');
    } catch {
      setMessage('Não foi possível cadastrar o SKU. Confira o código e suas permissões.');
    } finally {
      setSaving(false);
    }
  }
  return <form onSubmit={submit}>
    {message && <p role="status">{message}</p>}
    <fieldset disabled={saving}>
      <label>Produto<select value={product} onChange={e => setProduct(e.target.value)}>
        <option value="">Selecione um produto</option>
        {products.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select></label>
      <label>SKU<input value={sku} onChange={e => setSku(e.target.value)} /></label>
      <button disabled={!product || !sku.trim()}>Cadastrar SKU</button>
    </fieldset>
  </form>;
}
