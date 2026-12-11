import { useEffect, useId, useState, type FormEvent } from 'react';
import { supabase } from '../../lib/supabase';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { downloadSpreadsheet } from '../../lib/spreadsheet';
import { canPerform } from '../../lib/permissions';
import { useOrganizationRole } from '../../lib/useOrganizationRole';
import OrganizationScope from '../organizations/OrganizationScope';
import ProductEditor, { catalogColumns, type CatalogItem } from './ProductEditor';
import CatalogImport from './CatalogImport';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';

export default function CatalogPage() {
  return <div className="catalog-page"><PageHeader eyebrow="Operação" title="Cadastro de SKU" description="Organize produtos, variações, kits e informações logísticas em um único catálogo." />
    <OrganizationScope>{org => <Catalog key={org} org={org} />}</OrganizationScope>
  </div>;
}

function Catalog({ org }: { org: string }) {
  const role = useOrganizationRole(org);
  const writable = canPerform(role,'catalog','write');
  const [products,setProducts] = useState<{id:string;name:string}[]>([]);
  const [items,setItems] = useState<CatalogItem[]>([]);
  const [product,setProduct] = useState('');
  const [productSearch,setProductSearch] = useState('');
  const [sku,setSku] = useState('');
  const [editor,setEditor] = useState<Partial<CatalogItem>>();
  const [revision,setRevision] = useState(0);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const [search,setSearch] = useState('');
  const [page,setPage] = useState(0);
  const productOptionsId = useId();
  const refresh = () => setRevision(n => n+1);
  useEffect(() => {
    let active = true;
    const client = supabase;
    if (!client) return;
    let catalog = client.from('catalog_items').select('*').eq('organization_id',org).order('sku');
    const term=search.trim().replace(/[(),]/g,'');
    if(term) catalog=catalog.or(`sku.ilike.%${term}%,ean.eq.${term},produto.ilike.%${term}%`);
    Promise.all([
      client.from('products').select('id,name').eq('organization_id',org).order('name').order('id').range(0,99),
      catalog.range(page*50,page*50+49),
    ]).then(([p,v]) => {
      if(p.error||v.error) throw p.error??v.error;
      if(active){setProducts(p.data??[]);setItems((v.data??[]) as CatalogItem[]);}
    })
      .catch(() => { if (active) setMessage('Não foi possível carregar o catálogo.'); });
    return () => { active = false; };
  },[org,revision,page,search]);
  async function addSku(e: FormEvent) {
    e.preventDefault();
    if (!supabase || busy || !sku.trim() || !product) return;
    setBusy(true);
    try {
      const { error } = await supabase.rpc('save_catalog_item',{ org_id: org,item: { product_id:product,sku:sku.trim() } });
      if (error) throw error;
      setSku(''); setMessage('SKU cadastrado.'); refresh();
    } catch { setMessage('Não foi possível cadastrar o SKU. Confira o código e suas permissões.'); }
    finally { setBusy(false); }
  }
  async function exportAll(format:'csv'|'xlsx') {
    if(!supabase)return;
    const client=supabase;
    try {
      const rows=await fetchAllPages<CatalogItem>((from,to)=>client.from('catalog_items').select('*')
        .eq('organization_id',org).order('sku').range(from,to));
      await downloadSpreadsheet(format,catalogColumns,rows);
    } catch { setMessage('Falha ao exportar o catálogo.'); }
  }
  return <>{message && <p role="status">{message}</p>}
    {writable && <Surface title="Cadastrar produto ou variação" description="Adicione um SKU a um produto existente ou abra um cadastro completo."><form onSubmit={addSku}><fieldset disabled={busy}><legend>Adicionar variação</legend>
      <label>Produto<input type="search" role="combobox" list={productOptionsId} value={productSearch}
        placeholder="Digite o nome do produto" autoComplete="off" onChange={e=>{
          const value=e.target.value; setProductSearch(value);
          const normalized=value.trim().toLocaleLowerCase('pt-BR');
          setProduct(products.find(item=>item.name.toLocaleLowerCase('pt-BR')===normalized)?.id??'');
        }} /></label>
      <datalist id={productOptionsId}>{products.map(item=><option key={item.id} value={item.name} />)}</datalist>
      <label>SKU<input value={sku} onChange={e => setSku(e.target.value)} /></label>
      <button disabled={!product || !sku.trim()}>Cadastrar SKU</button></fieldset></form>
      <button onClick={() => setEditor({})}>Novo produto</button></Surface>}
    {editor && writable && <Surface title={editor.variation_id ? `Editar ${editor.sku}` : 'Novo produto'} description="Preencha os dados comerciais, logísticos e de estoque."><ProductEditor key={JSON.stringify(editor)} org={org} item={editor} skus={items}
      onClose={() => setEditor(undefined)}
      onSave={() => { setEditor(undefined); setMessage('Produto salvo.'); refresh(); }} /></Surface>}
    <Surface title="Produtos cadastrados" description="Pesquise, edite, duplique ou exporte os itens do catálogo."><div className="toolbar"><label>Consultar nome, SKU ou EAN<input type="search" value={search} onChange={e => {setSearch(e.target.value);setPage(0);}} /></label></div>
    <div className="table-scroll"><table><thead><tr><th>Produto</th><th>SKU</th><th>EAN</th><th>Marca</th><th>Categoria</th>
      {writable && <th>Ações</th>}</tr></thead><tbody>{items.map(row => <tr key={row.variation_id}>
        <td>{row.produto}</td><td>{row.sku}</td><td>{String(row.ean ?? '')}</td><td>{String(row.marca ?? '')}</td>
        <td>{String(row.categoria ?? '')}</td>{writable && <td><button onClick={() => setEditor(row)}>Editar {row.sku}</button>
        <button onClick={() => setEditor({ ...row, product_id:undefined, variation_id:undefined, sku:'', ean:'' })}>Duplicar {row.sku}</button></td>}
      </tr>)}</tbody></table></div>
    <button disabled={page===0} onClick={()=>setPage(value=>value-1)}>Página anterior</button>
    <button disabled={items.length<50} onClick={()=>setPage(value=>value+1)}>Próxima página</button>
    {(['csv','xlsx'] as const).map(format => <button key={format} onClick={() => void exportAll(format)}>Exportar {format.toUpperCase()}</button>)}
    {canPerform(role,'catalog','bulk_write') && <CatalogImport org={org} onApply={refresh} />}</Surface>
  </>;
}
