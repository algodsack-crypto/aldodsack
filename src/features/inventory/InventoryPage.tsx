import { useEffect, useSyncExternalStore, useState, type FormEvent } from 'react';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { supabase } from '../../lib/supabase';
import OrganizationScope from '../organizations/OrganizationScope';

type Variation = { organization_id: string; id: string; sku: string };
type Warehouse = { organization_id: string; id: string; name: string };
type Balance = {
  organization_id: string;
  variation_id: string;
  warehouse_id: string;
  sellable_physical: number;
  reserved: number;
  available: number;
};

type Adjustment = {
  org_id: string; variation_id: string; warehouse_id: string;
  operation: string; quantity: number; actor_id: string; reason: string;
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

  return <section>
    <h1>Estoque central</h1>
    <OrganizationScope disabled={saving}>{organizationId =>
      <OrganizationInventory key={JSON.stringify([userId, organizationId])}
        organizationId={organizationId} userId={userId} setSaving={setSaving} />
    }</OrganizationScope>
  </section>;
}

function OrganizationInventory({ organizationId, userId, setSaving }: {
  organizationId: string;
  userId: string;
  setSaving: (saving: boolean) => void;
}) {
  const [variations, setVariations] = useState<Variation[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [balances, setBalances] = useState<Balance[]>([]);
  const scope = JSON.stringify([userId, organizationId]);
  const attempt = useSyncExternalStore(subscribeToAttempts, () => attempts.get(scope));
  const saving = attempt?.status === 'pending';
  const completed = attempt?.status === 'completed';
  const draft = attempt?.command;
  const [variationId, setVariationId] = useState(draft?.variation_id ?? '');
  const [warehouseId, setWarehouseId] = useState(draft?.warehouse_id ?? '');
  const [operation, setOperation] = useState(draft?.operation ?? 'adjust_in');
  const [quantity, setQuantity] = useState(completed ? '' : draft?.quantity.toString() ?? '');
  const [reason, setReason] = useState(completed ? '' : draft?.reason ?? '');
  const [loading, setLoading] = useState('Carregando estoque…');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    setSaving(saving);
    return () => setSaving(false);
  }, [saving, setSaving]);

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
        const [catalog, locations, stock] = await Promise.all([
          fetchAllPages<Variation>((from, to) => client.from('variations')
            .select('organization_id,id,sku').eq('organization_id', organizationId).order('sku').range(from, to)),
          fetchAllPages<Warehouse>((from, to) => client.from('warehouses')
            .select('organization_id,id,name').eq('organization_id', organizationId)
            .order('name').order('id').range(from, to)),
          fetchAllPages<Balance>((from, to) => client.from('stock_balances').select('*')
            .eq('organization_id', organizationId).order('variation_id').order('warehouse_id').range(from, to)),
        ]);
        if (active) {
          setVariations(catalog);
          setWarehouses(locations);
          setBalances(stock);
          setLoading('');
        }
      } catch {
        if (active) setLoading('Não foi possível carregar o estoque.');
      }
    }
    void load();
    return () => { active = false; };
  }, [organizationId, revision]);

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

    const command = {
      org_id: organizationId, variation_id: variationId, warehouse_id: warehouseId,
      operation, quantity: amount, actor_id: userId, reason: reason.trim(),
    };
    const key = previous && JSON.stringify(previous.command) === JSON.stringify(command)
      ? previous.key : crypto.randomUUID();
    const submission: Attempt = { command, key, status: 'pending' };
    updateAttempt(scope, submission);

    let status: Attempt['status'];
    try {
      const result = await supabase.rpc('apply_inventory_command', {
        ...command, idempotency_key: key,
      });
      status = result.error ? 'retryable' : 'completed';
    } catch {
      status = 'retryable';
    }
    if (attempts.get(scope) === submission) updateAttempt(scope, { ...submission, status });
  }

  const itemNames = new Map(variations.map(item => [item.id, item.sku]));
  const locationNames = new Map(warehouses.map(location => [location.id, location.name]));

  const adjustmentError = error || (attempt?.status === 'retryable'
    ? 'Não foi possível registrar o ajuste. Confira o saldo e suas permissões.' : '');

  return <>
    {(saved || completed) && <p role="status">Ajuste registrado.</p>}
    {loading ? <p role="status">{loading}</p> : <>
      {balances.length === 0 ? <p>Nenhum saldo registrado.</p> : <div className="table-scroll"><table>
        <thead><tr><th>SKU</th><th>Depósito</th><th>Físico apto à venda</th><th>Reservado</th><th>Disponível</th></tr></thead>
        <tbody>{balances.map(balance => <tr key={JSON.stringify([balance.variation_id, balance.warehouse_id])}>
          <td>{itemNames.get(balance.variation_id) ?? balance.variation_id}</td>
          <td>{locationNames.get(balance.warehouse_id) ?? balance.warehouse_id}</td>
          <td>{balance.sellable_physical}</td><td>{balance.reserved}</td><td>{balance.available}</td>
        </tr>)}</tbody>
      </table></div>}
      <h2>Ajuste manual</h2>
      <form onSubmit={adjust}>
        <fieldset disabled={saving} aria-label="Dados do ajuste">
          <label>SKU<select value={variationId} onChange={event => setVariationId(event.target.value)}>
            <option value="">Selecione um SKU</option>
            {variations.map(item => <option key={item.id} value={item.id}>{item.sku}</option>)}
          </select></label>
          <label>Depósito<select value={warehouseId} onChange={event => setWarehouseId(event.target.value)}>
            <option value="">Selecione um depósito</option>
            {warehouses.map(location => <option key={location.id} value={location.id}>{location.name}</option>)}
          </select></label>
          <label>Operação<select value={operation} onChange={event => setOperation(event.target.value)}>
            <option value="adjust_in">Entrada</option><option value="adjust_out">Saída</option>
          </select></label>
          <label>Quantidade<input type="number" min="1" step="1" value={quantity}
            onChange={event => setQuantity(event.target.value)} /></label>
          <label>Motivo<input value={reason} onChange={event => setReason(event.target.value)} /></label>
          <button disabled={!variations.length || !warehouses.length}>Registrar ajuste</button>
        </fieldset>
        {adjustmentError && <p role="alert">{adjustmentError}</p>}
      </form>
    </>}
  </>;
}
