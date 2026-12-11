import { useState, type FormEvent } from 'react';
import { supabase } from '../../lib/supabase';

const textFields = { produto: 'Nome do produto', sku: 'Código SKU', ean: 'EAN', marca: 'Marca',
  descricao: 'Descrição', categoria: 'Categoria', fornecedor: 'Fornecedor' };
const numericFields = { peso_g: 'Peso (g)', altura_mm: 'Altura (mm)', largura_mm: 'Largura (mm)',
  comprimento_mm: 'Comprimento (mm)', custo_centavos: 'Custo unitário (centavos)',
  minimo: 'Estoque mínimo', reposicao: 'Ponto de reposição', maximo: 'Estoque máximo' };
export const catalogColumns = [...Object.keys(textFields), 'situacao', ...Object.keys(numericFields),
  'atributos', 'imagens', 'componentes'];
export type CatalogItem = Record<string, unknown> & { variation_id: string; product_id: string; produto: string; sku: string };

type AttributeRow = { name: string; value: string };
type ComponentRow = { sku: string; quantity: string };

export default function ProductEditor({ org, item, skus, onSave, onClose }: {
  org: string; item?: Partial<CatalogItem>; skus: { variation_id: string; sku: string }[];
  onSave: () => void; onClose: () => void;
}) {
  const [fields, setFields] = useState<Record<string,string>>(() => Object.fromEntries(catalogColumns.map(key => {
    const value = item?.[key];
    if (key === 'atributos' || key === 'componentes') return [key, ''];
    if (key === 'imagens') return [key, (value as string[] ?? []).join('\n')];
    return [key, String(value ?? (key === 'situacao' ? 'active' : ''))];
  })));
  const [attributes,setAttributes] = useState<AttributeRow[]>(() =>
    Object.entries((item?.atributos as Record<string,unknown>) ?? {}).map(([name,value]) => ({ name,value:String(value) })));
  const [components,setComponents] = useState<ComponentRow[]>(() =>
    ((item?.componentes as {sku:string;quantity:number}[]) ?? []).map(row => ({ sku:row.sku,quantity:String(row.quantity) })));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const change = (key: string, value: string) => setFields(current => ({ ...current, [key]: value }));
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!supabase || busy) return;
    setBusy(true);
    try {
      const payload: Record<string, unknown> = { ...fields, product_id: item?.product_id, variation_id: item?.variation_id,
        atributos: Object.fromEntries(attributes.filter(row => row.name.trim()).map(row => [row.name.trim(),row.value])),
        componentes: components.filter(row => row.sku).map(row => ({ sku:row.sku,quantity:Number(row.quantity) })),
        imagens: fields.imagens.split('\n').map(url => url.trim()).filter(Boolean) };
      for (const key of Object.keys(numericFields)) payload[key] = fields[key] === '' ? null : Number(fields[key]);
      const { error } = await supabase.rpc('save_catalog_item', { org_id: org, item: payload });
      if (error) throw error;
      onSave();
    } catch {
      setMessage('Falha ao salvar. Confira SKU, EAN, limites, imagens e componentes.');
    } finally { setBusy(false); }
  }
  const renderNumber = (key: string) => <label key={key}>{numericFields[key as keyof typeof numericFields]}<input type="number" min="0"
    step={key.endsWith('_mm') || key==='peso_g' ? 'any' : '1'} value={fields[key]} onChange={e => change(key,e.target.value)} /></label>;
  return <form className="product-editor" onSubmit={submit}>
    <fieldset className="form-section" disabled={busy}><legend>Informações básicas</legend>
      {Object.entries(textFields).map(([key, label]) => <label key={key}>{label}
        <input required={['produto','sku'].includes(key)} value={fields[key]} onChange={e => change(key,e.target.value)} /></label>)}
      <label>Situação<select value={fields.situacao} onChange={e => change('situacao',e.target.value)}>
        <option value="draft">Rascunho</option><option value="active">Ativo</option><option value="archived">Arquivado</option>
      </select></label>
    </fieldset>
    <fieldset className="form-section" disabled={busy}><legend>Logística</legend>
      {['peso_g','altura_mm','largura_mm','comprimento_mm'].map(renderNumber)}
    </fieldset>
    <fieldset className="form-section form-section-wide" disabled={busy}><legend>Estoque e composição</legend>
      {['custo_centavos','minimo','reposicao','maximo'].map(renderNumber)}
      <fieldset className="subsection"><legend>Atributos</legend>{attributes.map((row,index) => <div key={index}>
      <label>Nome do atributo {index+1}<input value={row.name} onChange={e => setAttributes(current =>
        current.map((value,position) => position===index ? {...value,name:e.target.value} : value))} /></label>
      <label>Valor do atributo {index+1}<input value={row.value} onChange={e => setAttributes(current =>
        current.map((value,position) => position===index ? {...value,value:e.target.value} : value))} /></label>
      <button type="button" onClick={() => setAttributes(current => current.filter((_,position) => position!==index))}>Remover atributo {index+1}</button>
    </div>)}<button type="button" onClick={() => setAttributes(current => [...current,{name:'',value:''}])}>Adicionar atributo</button></fieldset>
    <label>Imagens (uma URL HTTPS por linha)<textarea value={fields.imagens} onChange={e => change('imagens',e.target.value)} /></label>
    <fieldset className="subsection"><legend>Componentes do kit</legend>{components.map((row,index) => <div key={index}>
      <label>SKU do componente {index+1}<select value={row.sku} onChange={e => setComponents(current =>
        current.map((value,position) => position===index ? {...value,sku:e.target.value} : value))}>
        <option value="">Selecione um SKU</option>{skus.filter(sku => sku.variation_id!==item?.variation_id).map(sku =>
          <option key={sku.variation_id} value={sku.sku}>{sku.sku}</option>)}</select></label>
      <label>Quantidade do componente {index+1}<input type="number" min="1" step="1" value={row.quantity}
        onChange={e => setComponents(current => current.map((value,position) =>
          position===index ? {...value,quantity:e.target.value} : value))} /></label>
      <button type="button" onClick={() => setComponents(current => current.filter((_,position) => position!==index))}>Remover componente {index+1}</button>
    </div>)}<button type="button" onClick={() => setComponents(current => [...current,{sku:'',quantity:'1'}])}>Adicionar componente</button></fieldset>
    </fieldset>
    <div className="form-actions"><button disabled={busy}>Salvar produto</button><button className="secondary" type="button" disabled={busy} onClick={onClose}>Cancelar</button></div>
    {message && <p role="alert">{message}</p>}
  </form>;
}
