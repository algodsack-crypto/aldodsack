import { useEffect, useState } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';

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
type Variation = { organization_id: string; id: string; sku: string };

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const channels: Record<string, string> = { ML: 'Mercado Livre', Shopee: 'Shopee' };
const statuses: Record<string, string> = {
  active: 'Ativo', paused: 'Pausado', inactive: 'Inativo', closed: 'Encerrado', draft: 'Rascunho',
};

function ListingLink({ listing, variations, onSaved }: {
  listing: Listing;
  variations: Variation[];
  onSaved: () => void;
}) {
  const [variationId, setVariationId] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const linkedVariation = listing.variation_id;
  async function save() {
    const { organization_id, channel, account_id, external_listing_id, external_variation_id } = listing;
    if (!supabase || external_variation_id === null || !(linkedVariation || variationId) || saving) return;
    setSaving(true);
    setError('');
    const key = { organization_id, channel, account_id, external_listing_id, external_variation_id };
    try {
      if (linkedVariation) {
        const result = await supabase.from('listing_mappings').delete()
          .match({ ...key, variation_id: linkedVariation }).select('variation_id');
        if (result.error || !result.data?.length) throw new Error();
      } else {
        const result = await supabase.from('listing_mappings').insert({ ...key, variation_id: variationId });
        if (result.error?.code === '23505') {
          setError('Esta variação do anúncio já está vinculada.');
          return;
        }
        if (result.error) throw result.error;
      }
      onSaved();
    } catch {
      setError(linkedVariation
        ? 'Não foi possível desvincular a variação do anúncio. Confira suas permissões e se o vínculo ainda existe.'
        : 'Não foi possível vincular a variação do anúncio.');
    } finally {
      setSaving(false);
    }
  }

  return <>
    <span>{listing.sku ?? 'Sem vínculo'}</span>{' '}
    {linkedVariation ? (
      <button disabled={saving} onClick={() => void save()}>Desvincular</button>
    ) : listing.external_variation_id !== null && variations.length > 0 && <>
      <select aria-label="SKU para vínculo" value={variationId} disabled={saving}
        onChange={event => setVariationId(event.target.value)}>
        <option value="">Selecione um SKU</option>
        {variations.map(variation => <option key={variation.id} value={variation.id}>{variation.sku}</option>)}
      </select>{' '}
      <button disabled={!variationId || saving} onClick={() => void save()}>Vincular</button>
    </>}
    {error && <p role="alert">{error}</p>}
  </>;
}

export default function MappingPage() {
  return <section>
    <h1>Vínculos de anúncios</h1>
    <OrganizationScope>{organizationId =>
      <OrganizationMappings key={organizationId} organizationId={organizationId} />
    }</OrganizationScope>
  </section>;
}

function OrganizationMappings({ organizationId }: { organizationId: string }) {
  const [listings, setListings] = useState<Listing[]>([]);
  const [variations, setVariations] = useState<Variation[]>([]);
  const [message, setMessage] = useState('Carregando anúncios…');
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    let active = true;
    const client = supabase;
    async function load() {
      try {
        if (!client) throw new Error();
        const [rows, catalog] = await Promise.all([
          fetchAllPages<Listing>((from, to) => client.from('listing_stock').select('*')
            .eq('organization_id', organizationId).order('channel').order('account_id')
            .order('external_listing_id').order('external_variation_id').range(from, to)),
          fetchAllPages<Variation>((from, to) => client.from('variations')
            .select('organization_id,id,sku').eq('organization_id', organizationId).order('sku').range(from, to)),
        ]);
        if (active) {
          setListings(rows);
          setVariations(catalog);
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
  return <div className="table-scroll"><table>
      <thead><tr><th>Canal</th><th>Conta</th><th>Anúncio</th><th>ID externo</th><th>Variação externa</th>
        <th>Preço</th><th>Situação</th><th>SKU</th><th>Disponível</th></tr></thead>
      <tbody>{listings.map(listing => <tr key={JSON.stringify([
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
    </table></div>;
}
