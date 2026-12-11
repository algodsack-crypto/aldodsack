import { useEffect, useSyncExternalStore, useState, type FormEvent } from 'react';
import { supabase } from '../../lib/supabase';
import { canPerform } from '../../lib/permissions';
import { useOrganizationRole } from '../../lib/useOrganizationRole';
import StockHistory, { operationLabels, type Movement } from './StockHistory';
import ReplenishmentPage, { type Suggestion } from './ReplenishmentPage';
import OrganizationScope from '../organizations/OrganizationScope';
import { fetchAllPages } from '../../lib/fetchAllPages';
import PageHeader from '../../components/PageHeader';
import Surface from '../../components/Surface';

type Variation = { organization_id: string; id: string; sku: string; ean: string | null };
type Warehouse = { organization_id: string; id: string; name: string };
type Balance = {
  organization_id: string;
  variation_id: string;
  warehouse_id: string;
  sellable_physical: number;
  physical: number; damaged: number; incoming: number; in_transit: number; average_cost_minor: number;
  reserved: number;
  available: number;
};

type Bin = { variation_id: string; warehouse_id: string; bin: string };
type Kit = { variation_id: string; warehouse_id: string; available: number };
type Reservation = { id: string; remaining: number };

type Adjustment = {
  org_id: string; variation_id: string; warehouse_id: string;
  operation: string; quantity: number; reason: string; destination_warehouse_id?: string;
  unit_cost_minor?: number; receipt_source?: string; reservation_id?: string;
};
type Attempt = { command: Adjustment; key: string; status: 'pending' | 'retryable' | 'completed' };

// The RPC can settle between mounts. Only the page that displays a completion consumes it.
const attempts = new Map<string, Attempt>();
const attemptListeners = new Set<() => void>();

function subscribeToAttempts(listener: () => void) {
  attemptListeners.add(listener);
  return () => { attemptListeners.delete(listener); };
}

function updateAttempt(scope: string, attempt?: Attempt) {
  if (attempt) attempts.set(scope, attempt);
  else attempts.delete(scope);
  attemptListeners.forEach(listener => listener());
}

export default function InventoryPage({ userId }: { userId: string }) {
  const [saving, setSaving] = useState(false);

  return <div className="inventory-page">
    <PageHeader eyebrow="Operação" title="Estoque central" description="Consulte saldos, registre movimentações e acompanhe o histórico por SKU e depósito." />
    <OrganizationScope disabled={saving}>{organizationId =>
      <OrganizationInventory key={JSON.stringify([userId, organizationId])}
        organizationId={organizationId} userId={userId} setSaving={setSaving} />
    }</OrganizationScope>
  </div>;
}

function OrganizationInventory({ organizationId, userId, setSaving }: {
  organizationId: string;
  userId: string;
  setSaving: (saving: boolean) => void;
}) {
  const [variations, setVariations] = useState<Variation[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [balances, setBalances] = useState<Balance[]>([]);
  const [history,setHistory] = useState<Movement[]>([]);
  const [bins,setBins] = useState<Bin[]>([]);
  const [kits,setKits] = useState<Kit[]>([]);
  const [reservations,setReservations] = useState<Reservation[]>([]);
  const [suggestions,setSuggestions] = useState<Suggestion[]>([]);
  const role=useOrganizationRole(organizationId);
  const scope = JSON.stringify([userId, organizationId]);
  const attempt = useSyncExternalStore(subscribeToAttempts, () => attempts.get(scope));
  const saving = attempt?.status === 'pending';
  const completed = attempt?.status === 'completed';
  const draft = attempt?.command;
  const [variationId, setVariationId] = useState(draft?.variation_id ?? '');
  const [skuSearch,setSkuSearch] = useState('');
  const [warehouseId, setWarehouseId] = useState(draft?.warehouse_id ?? '');
  const [operation, setOperation] = useState(draft?.operation ?? 'adjust_in');
  const [quantity, setQuantity] = useState(completed ? '' : draft?.quantity.toString() ?? '');
  const [reason, setReason] = useState(completed ? '' : draft?.reason ?? '');
  const [destination,setDestination] = useState(draft?.destination_warehouse_id ?? '');
  const [unitCost,setUnitCost] = useState(draft?.unit_cost_minor?.toString() ?? '');
  const [source,setSource] = useState(draft?.receipt_source ?? 'purchase');
  const [reservation,setReservation] = useState(draft?.reservation_id ?? '');
  const [scan,setScan] = useState('');
  const [bin,setBin] = useState('');
  const [warehouseName,setWarehouseName] = useState('');
  const [locationMessage,setLocationMessage] = useState('');
  const [savingLocation,setSavingLocation] = useState(false);
  const [loading, setLoading] = useState('Carregando estoque…');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [revision, setRevision] = useState(0);
  const [historySku,setHistorySku]=useState('');
  const [historySkuSearch,setHistorySkuSearch]=useState('');
  const [historyWarehouse,setHistoryWarehouse]=useState('');
  const [historyFrom,setHistoryFrom]=useState('');
  const [historyTo,setHistoryTo]=useState('');
  const [historyPage,setHistoryPage]=useState(0);
  const operationPermissions:Record<string,string>={
    adjust_in:'adjust',adjust_out:'adjust',transfer:'transfer',receipt:'receive',incoming:'receive',
    in_transit:'receive',repair:'receive',reserve:'reserve',release:'reserve',capture:'capture',damage:'write_off',
  };
  const allowedOperations=Object.entries(operationLabels).filter(([key]) => key!=='sale' &&
    canPerform(role,'inventory',operationPermissions[key]));
  const writable=allowedOperations.length>0;

  useEffect(()=>{
    if(!variationId)return;
    const selected=variations.find(item=>item.id===variationId);
    if(selected&&selected.sku!==skuSearch)setSkuSearch(selected.sku);
  },[variationId,variations]);

  useEffect(()=>{
    if(!historySku)return;
    const selected=variations.find(item=>item.id===historySku);
    if(selected&&selected.sku!==historySkuSearch)setHistorySkuSearch(selected.sku);
  },[historySku,variations]);

  useEffect(() => {
    if(allowedOperations.length && !allowedOperations.some(([key]) => key===operation))setOperation(allowedOperations[0][0]);
  },[role,operation]);

  useEffect(() => {
    setSaving(saving || savingLocation);
    return () => setSaving(false);
  }, [saving, savingLocation, setSaving]);

  useEffect(() => {
    if (attempt?.status !== 'completed' || attempts.get(scope) !== attempt) return;
    setQuantity('');
    setReason('');
    setSaved(true);
    setLoading('Carregando estoque…');
    setRevision(current => current + 1);
    updateAttempt(scope);
  }, [attempt, scope]);

  useEffect(() => {
    let active = true;
    const client = supabase;
    async function load() {
      try {
        if (!client) throw new Error();
        const read = <T,>(table:string,columns:string,limit:number,...order:string[]) => {
          let query=client.from(table).select(columns).eq('organization_id',organizationId);
          for(const key of order)query=query.order(key,{ascending:key!=='created_at'});
          return query.range(0,limit-1) as unknown as PromiseLike<{data:T[];error:unknown}>;
        };
        let stockQuery=client.from('stock_balances').select('*').eq('organization_id',organizationId)
          .order('variation_id').order('warehouse_id');
        let movesQuery=client.from('stock_movements').select('*').eq('organization_id',organizationId)
          .order('created_at',{ascending:false}).order('id');
        let reorderQuery=client.from('replenishment').select('*').eq('organization_id',organizationId)
          .order('variation_id').order('warehouse_id');
        if(historySku){stockQuery=stockQuery.eq('variation_id',historySku);movesQuery=movesQuery.eq('variation_id',historySku);reorderQuery=reorderQuery.eq('variation_id',historySku);}
        if(historyWarehouse){stockQuery=stockQuery.eq('warehouse_id',historyWarehouse);movesQuery=movesQuery.eq('warehouse_id',historyWarehouse);reorderQuery=reorderQuery.eq('warehouse_id',historyWarehouse);}
        if(historyFrom)movesQuery=movesQuery.gte('created_at',`${historyFrom}T00:00:00Z`);
        if(historyTo)movesQuery=movesQuery.lt('created_at',`${historyTo}T00:00:00Z`);
        const [catalogRows,locationsResult,stockResult,movesResult,addressesResult,kitsResult,heldResult,reorderResult] = await Promise.all([
          fetchAllPages<Variation>((from,to) => client.from('variations')
            .select('organization_id,id,sku,ean').eq('organization_id',organizationId)
            .order('sku').order('id').range(from,to)),
          read<Warehouse>('warehouses','organization_id,id,name',100,'name','id'),
          stockQuery.range(0,49),
          movesQuery.range(historyPage*50,historyPage*50+49),
          read<Bin>('sku_locations','*',100,'variation_id','warehouse_id'),
          read<Kit>('kit_stock','*',100,'variation_id','warehouse_id'),
          read<Reservation>('stock_reservations','id,remaining',100,'id'),
          reorderQuery.range(0,49),
        ]);
        const results=[locationsResult,stockResult,movesResult,addressesResult,kitsResult,heldResult,reorderResult];
        if(results.some(result=>result.error))throw results.find(result=>result.error)?.error;
        if (active) {
          setVariations(catalogRows); setWarehouses(locationsResult.data??[]);
          setBalances((stockResult.data??[]) as Balance[]); setHistory((movesResult.data??[]) as Movement[]);
          setBins(addressesResult.data??[]); setKits(kitsResult.data??[]);
          setReservations(heldResult.data??[]); setSuggestions((reorderResult.data??[]) as Suggestion[]);
          setLoading('');
        }
      } catch {
        if (active) setLoading('Não foi possível carregar o estoque.');
      }
    }
    void load();
    return () => { active = false; };
  }, [organizationId,revision,historySku,historyWarehouse,historyFrom,historyTo,historyPage]);

  async function adjust(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const previous = attempts.get(scope);
    if (!supabase || previous?.status === 'pending' || previous?.status === 'completed') return;
    setError('');
    setSaved(false);
    if (!reason.trim()) {
      setError('Informe o motivo do ajuste.');
      return;
    }
    const amount = Number(quantity);
    if (!variationId || !warehouseId || !Number.isInteger(amount) || amount < 1 || amount > 2147483647) {
      setError('Selecione o SKU, o depósito e informe uma quantidade inteira válida.');
      return;
    }

    const command: Adjustment = {
      org_id: organizationId, variation_id: variationId, warehouse_id: warehouseId,
      operation, quantity: amount, reason: reason.trim(),
      ...(operation === 'transfer' && { destination_warehouse_id: destination }),
      ...(operation === 'receipt' && { unit_cost_minor: Number(unitCost), receipt_source: source }),
      ...(['release','capture'].includes(operation) && { reservation_id: reservation }),
    };
    const key = previous && JSON.stringify(previous.command) === JSON.stringify(command)
      ? previous.key : crypto.randomUUID();
    const submission: Attempt = { command, key, status: 'pending' };
    updateAttempt(scope, submission);

    let status: Attempt['status'];
    try {
      const { operation: op, ...fields } = command;
      const args = { ...fields, idempotency_key: key };
      let result;
      if (op === 'transfer') result = await supabase.rpc('stock_transfer', args);
      else if (op === 'receipt') result = await supabase.rpc('stock_receipt', args);
      else if (['damage','repair','incoming','in_transit'].includes(op))
        result = await supabase.rpc('stock_reclassify', { ...args, operation: op });
      else result = await supabase.rpc('apply_inventory_command', { ...args, operation: op, actor_id: userId });
      status = result.error ? 'retryable' : 'completed';
    } catch {
      status = 'retryable';
    }
    if (attempts.get(scope) === submission) updateAttempt(scope, { ...submission, status });
  }

  const itemNames = new Map(variations.map(item => [item.id, item.sku]));
  const locationNames = new Map(warehouses.map(location => [location.id, location.name]));

  const address = bins.find(row => row.variation_id === variationId && row.warehouse_id === warehouseId);
  const currentHolds = history.filter(row => row.operation === 'reserve' && row.variation_id === variationId && row.warehouse_id === warehouseId)
    .map(row => reservations.find(r => r.id === row.id)).filter(r => r && r.remaining > 0);
  async function saveLocation(kind: 'bin' | 'warehouse') {
    if (!supabase || savingLocation) return;
    setSavingLocation(true);
    try {
      const result = kind === 'bin'
        ? await supabase.rpc('assign_stock_bin',{ org_id:organizationId, variation_id:variationId, warehouse_id:warehouseId, bin_code:bin })
        : await supabase.rpc('create_stock_warehouse',{ org_id:organizationId, warehouse_name:warehouseName });
      if (result.error) throw result.error;
      setLocationMessage('Localização salva.'); setRevision(n => n+1);
      setBin(''); setWarehouseName('');
    } catch { setLocationMessage('Não foi possível salvar a localização.'); }
    finally { setSavingLocation(false); }
  }

  const adjustmentError = error || (attempt?.status === 'retryable'
    ? 'Não foi possível registrar o ajuste. Confira o saldo e suas permissões.' : '');

  return <>
    {(saved || completed) && <p role="status">{operation.startsWith('adjust_') ? 'Ajuste registrado.' : 'Movimentação registrada.'}</p>}
    {loading ? <p role="status">{loading}</p> : <>
      <Surface title="Saldos por depósito" description="Posição física, reservas e disponibilidade de cada SKU.">
      {balances.length === 0 ? <div className="empty-state"><strong>Nenhum saldo registrado.</strong><span>Registre uma entrada para iniciar o controle deste estoque.</span></div> : <div className="table-scroll"><table>
        <thead><tr><th>SKU</th><th>Depósito</th><th>Físico</th><th>Reservado</th><th>Disponível</th>
          <th>Avariado</th><th>Previsto</th><th>Em trânsito</th><th>Endereço</th><th>Valor apto (R$)</th><th>Valor avariado (R$)</th></tr></thead>
        <tbody>{balances.map(balance => <tr key={JSON.stringify([balance.variation_id, balance.warehouse_id])}>
          <td>{itemNames.get(balance.variation_id) ?? balance.variation_id}</td>
          <td>{locationNames.get(balance.warehouse_id) ?? balance.warehouse_id}</td>
          <td>{balance.physical ?? balance.sellable_physical}</td><td>{balance.reserved}</td><td>{balance.available}</td><td>{balance.damaged}</td><td>{balance.incoming}</td>
          <td>{balance.in_transit}</td><td>{bins.find(b => b.variation_id===balance.variation_id && b.warehouse_id===balance.warehouse_id)?.bin}</td>
          <td>{(balance.sellable_physical*balance.average_cost_minor/100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})}</td>
          <td>{(balance.damaged*balance.average_cost_minor/100).toLocaleString('pt-BR',{minimumFractionDigits:2,maximumFractionDigits:2})}</td>
        </tr>)}</tbody>
      </table></div>}
      {kits.length>0 && <section><h2>Disponibilidade dos kits</h2><ul>{kits.map(k =>
        <li key={k.variation_id+k.warehouse_id}>{itemNames.get(k.variation_id)} · {locationNames.get(k.warehouse_id)} · {k.available} disponível(is)</li>)}</ul></section>}
      </Surface>
      <Surface title="Movimentar estoque" description="Localize o SKU e registre entradas, saídas, transferências ou reservas.">
      <label>Ler código de barras<input value={scan} disabled={saving} onChange={e => setScan(e.target.value)}
        onKeyDown={e => { if (e.key !== 'Enter') return; e.preventDefault();
          const match = variations.find(v => v.ean && v.ean === scan.trim());
          setVariationId(match?.id ?? ''); setSkuSearch(match?.sku??''); setError(match ? '' : 'EAN não encontrado.');
        }} /></label>
      {scan && variationId && <p>SKU localizado: {itemNames.get(variationId)}</p>}
      {writable && <>
      <form onSubmit={adjust}>
        <fieldset disabled={saving} aria-label="Dados do ajuste">
          <label>SKU<input type="search" list="inventory-sku-options" value={skuSearch}
            placeholder="Digite para buscar um SKU" autoComplete="off"
            onChange={event=>{const value=event.target.value;setSkuSearch(value);
              const normalized=value.trim().toLocaleLowerCase('pt-BR');
              setVariationId(variations.find(item=>item.sku.toLocaleLowerCase('pt-BR')===normalized)?.id??'');
            }} /></label>
          <datalist id="inventory-sku-options">
            {variations.map(item=><option key={item.id} value={item.sku} />)}
          </datalist>
          <label>Depósito<select value={warehouseId} onChange={event => setWarehouseId(event.target.value)}>
            <option value="">Selecione um depósito</option>
            {warehouses.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
          </select></label>
          <label>Operação<select value={operation} onChange={event => setOperation(event.target.value)}>
            {allowedOperations.map(([key,label]) =>
              <option key={key} value={key}>{label}</option>)}
          </select></label>
          {operation === 'transfer' && <label>Depósito de destino<select required value={destination}
            onChange={e => setDestination(e.target.value)}><option value="">Selecione o destino</option>
            {warehouses.filter(w => w.id !== warehouseId).map(w => <option key={w.id} value={w.id}>{w.name}</option>)}</select></label>}
          {operation === 'receipt' && <><label>Origem do recebimento<select value={source} onChange={e => setSource(e.target.value)}>
            <option value="purchase">Compra direta</option><option value="incoming">Entrada prevista</option>
            <option value="in_transit">Em trânsito</option></select></label>
            <label>Custo unitário (centavos)<input type="number" min="0" step="1" required value={unitCost} onChange={e => setUnitCost(e.target.value)} /></label></>}
          {['release','capture'].includes(operation) && <label>Reserva<select required value={reservation} onChange={e => setReservation(e.target.value)}>
            <option value="">Selecione a reserva</option>{currentHolds.map(r => r && <option key={r.id} value={r.id}>{r.id} · {r.remaining}</option>)}</select></label>}
          <label>Quantidade<input type="number" min="1" step="1" value={quantity}
            onChange={event => setQuantity(event.target.value)} /></label>
          <label>Motivo<input value={reason} onChange={event => setReason(event.target.value)} /></label>
          <button disabled={!variations.length || !warehouses.length}>{operation.startsWith('adjust_') ? 'Registrar ajuste' : 'Registrar movimentação'}</button>
        </fieldset>
      </form>
      {canPerform(role,'inventory','transfer') && <fieldset disabled={savingLocation || saving}><legend>Depósitos e endereços</legend>
        <label>Novo depósito<input value={warehouseName} onChange={e => setWarehouseName(e.target.value)} /></label>
        <button disabled={!warehouseName.trim()} onClick={() => void saveLocation('warehouse')}>Criar depósito</button>
        <label>Endereço de separação<input value={bin} placeholder={address?.bin} onChange={e => setBin(e.target.value)} /></label>
        <button disabled={!warehouseId || !variationId || !bin.trim()} onClick={() => void saveLocation('bin')}>Atribuir endereço</button>
        {locationMessage && <p role="status">{locationMessage}</p>}
      </fieldset>}</>}
      {adjustmentError && <p role="alert">{adjustmentError}</p>}
      </Surface>
      <ReplenishmentPage rows={suggestions} locations={locationNames} />
      <Surface title="Histórico de estoque" description="Filtre e audite todas as movimentações registradas.">
      <fieldset><legend>Filtros do histórico</legend>
        <label>Filtrar histórico por SKU<input type="search" list="inventory-history-sku-options"
          value={historySkuSearch} placeholder="Digite para buscar; vazio mostra todos" autoComplete="off"
          onChange={event=>{const value=event.target.value;setHistorySkuSearch(value);
            const normalized=value.trim().toLocaleLowerCase('pt-BR');
            setHistorySku(variations.find(item=>item.sku.toLocaleLowerCase('pt-BR')===normalized)?.id??'');
            setHistoryPage(0);
          }} /></label>
        <datalist id="inventory-history-sku-options">
          {variations.map(item=><option key={item.id} value={item.sku} />)}
        </datalist>
        <label>Filtrar histórico por depósito<select value={historyWarehouse} onChange={e => {setHistoryWarehouse(e.target.value);setHistoryPage(0);}}>
          <option value="">Todos os depósitos</option>{warehouses.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
        <label>Histórico desde<input type="date" value={historyFrom} onChange={e => {setHistoryFrom(e.target.value);setHistoryPage(0);}} /></label>
        <label>Histórico até<input type="date" value={historyTo} onChange={e => {setHistoryTo(e.target.value);setHistoryPage(0);}} /></label>
      </fieldset>
      <StockHistory rows={history} locations={locationNames} skus={itemNames} />
      <button disabled={historyPage===0} onClick={()=>setHistoryPage(value=>value-1)}>Histórico anterior</button>
      <button disabled={history.length<50} onClick={()=>setHistoryPage(value=>value+1)}>Próximo histórico</button>
      </Surface>
    </>}
  </>;
}
