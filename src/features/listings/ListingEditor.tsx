import { useRef, useState } from 'react';

export type EditableListing = {
  organization_id: string; channel: string; account_id: string; external_listing_id: string; external_variation_id: string;
  title: string; description: string; images: string[]; attributes: Record<string, unknown>; variations: unknown[];
  price_minor: number; status: string;
};
type Preview = { token: string; hash: string; affected: number; expires_at: string };

export function ListingEditor({ listing, capabilities, previewCommand, applyCommand }: {
  listing: EditableListing; capabilities: string[];
  previewCommand: (organizationId: string, commands: Record<string, unknown>[]) => Promise<Preview>;
  applyCommand: (organizationId: string, token: string, hash: string) => Promise<{ affected: number }>;
}) {
  const canEdit = capabilities.includes('listing.edit'); const canPrice = capabilities.includes('price.write');
  const [draft, setDraft] = useState({ ...listing, images: listing.images.join('\n'), attributes: JSON.stringify(listing.attributes), variations: JSON.stringify(listing.variations), price: (listing.price_minor / 100).toFixed(2).replace('.', ',') });
  const [preview, setPreview] = useState<Preview | null>(null); const [confirmed, setConfirmed] = useState(false);
  const attempt=useRef<{signature:string;key:string}|null>(null);
  const draftPriceMinor=Math.round(Number(draft.price.replace(',', '.'))*100);
  const priceChanged=draftPriceMinor!==listing.price_minor;const priceBlocked=priceChanged&&!canPrice;
  async function previewNow() {
    const payload:Record<string,unknown> = { title: draft.title, description: draft.description, images: draft.images.split('\n').filter(Boolean),
      attributes: JSON.parse(draft.attributes), variations: JSON.parse(draft.variations), status: draft.status };
    if(priceChanged)payload.price_minor=draftPriceMinor;
    const signature=JSON.stringify(payload);
    if(attempt.current?.signature!==signature)attempt.current={signature,key:crypto.randomUUID()};
    setPreview(await previewCommand(listing.organization_id, [{ channel: listing.channel, account_id: listing.account_id,
      external_listing_id: listing.external_listing_id, external_variation_id: listing.external_variation_id, kind: 'edit',
      idempotency_key:attempt.current.key,payload }]));
  }
  async function applyNow() { if (preview && confirmed) { await applyCommand(listing.organization_id, preview.token, preview.hash); attempt.current=null; } }
  return <fieldset><legend>Editor do anúncio</legend>
    {!canEdit && <p>A conta não permite editar anúncios.</p>}{!canPrice && <p>A conta não permite alterar preços.</p>}
    {priceBlocked&&<p role="alert">A conta perdeu a permissão para alterar preços. Restaure o preço original para continuar.</p>}
    <label>Título<input disabled={!canEdit} value={draft.title} onChange={e => setDraft({ ...draft, title: e.target.value })} /></label>
    <label>Descrição<textarea disabled={!canEdit} value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} /></label>
    <label>Imagens<textarea disabled={!canEdit} value={draft.images} onChange={e => setDraft({ ...draft, images: e.target.value })} /></label>
    <label>Atributos<textarea disabled={!canEdit} value={draft.attributes} onChange={e => setDraft({ ...draft, attributes: e.target.value })} /></label>
    <label>Variações<textarea disabled={!canEdit} value={draft.variations} onChange={e => setDraft({ ...draft, variations: e.target.value })} /></label>
    <label>Preço<input disabled={!canPrice} value={draft.price} onChange={e => setDraft({ ...draft, price: e.target.value })} /></label>
    <label>Status<select disabled={!canEdit} value={draft.status} onChange={e => setDraft({ ...draft, status: e.target.value })}><option value="active">Ativo</option><option value="paused">Pausado</option></select></label>
    <button disabled={!canEdit||priceBlocked} onClick={() => void previewNow()}>Pré-visualizar alteração</button>
    {preview && <div><p>{preview.affected} anúncio afetado</p><label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />Confirmo a alteração de {preview.affected} anúncio</label>
      <button disabled={!confirmed} onClick={() => void applyNow()}>Confirmar e enfileirar</button></div>}
  </fieldset>;
}
