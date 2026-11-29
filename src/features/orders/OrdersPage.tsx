import { useEffect, useMemo, useState } from 'react';
import { supabase } from '../../lib/supabase';

import OrganizationScope from '../organizations/OrganizationScope';
import { fetchAllPages } from '../../lib/fetchAllPages';
import { downloadCsv } from '../../lib/csv';
import OrderDetails, { type OrderItem } from './OrderDetails';

const labels: Record<string, string> = {
  pending: 'Pendente', paid: 'Pago', shipped: 'Enviado', cancelled: 'Cancelado',
  cancellation_review: 'Cancelamento em análise', cancelled_before_dispatch: 'Cancelado antes do envio',
  return_requested: 'Aguardando devolução', return_received: 'Recebido para avaliação',
  return_sellable: 'Devolvido ao estoque', return_unsellable: 'Sem condição de venda',
};

export type Order = { id: string; external_order_id: string; channel: string; status: string; created_at?: string };

export function filterOrders(orders:Order[],query:string,channel:string,status:string) {
  const normalized=query.trim().toLocaleLowerCase('pt-BR');
  return orders.filter(order=>(!channel||order.channel===channel)&&(!status||order.status===status)
    &&(!normalized||order.external_order_id.toLocaleLowerCase('pt-BR').includes(normalized)));
}

export default function OrdersPage() {
  return <section>
    <h1>Pedidos</h1>
    <OrganizationScope>{organizationId =>
      <OrganizationOrders key={organizationId} organizationId={organizationId} />
    }</OrganizationScope>
  </section>;
}

function OrganizationOrders({ organizationId }: { organizationId: string }) {
  const [orders, setOrders] = useState<Order[]>([]);
  const [items,setItems]=useState<OrderItem[]>([]);
  const [message, setMessage] = useState('Carregando pedidos…');
  const [query,setQuery]=useState(''); const [channel,setChannel]=useState(''); const [status,setStatus]=useState('');

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const client = supabase;
        if (!client) throw new Error();
        const [data,itemRows] = await Promise.all([
          fetchAllPages<Order>((from, to) => client.from('orders')
            .select('id,external_order_id,channel,status,created_at').eq('organization_id', organizationId)
            .order('created_at', { ascending: false }).order('id').range(from, to)),
          fetchAllPages<OrderItem>((from,to)=>client.from('order_items')
            .select('order_id,variation_id,warehouse_id,quantity').eq('organization_id',organizationId)
            .order('order_id').order('variation_id').order('warehouse_id').range(from,to)),
        ]);
        if (active) {
          setOrders(data ?? []);
          setItems(itemRows);
          setMessage(data?.length ? '' : 'Nenhum pedido encontrado.');
        }
      } catch {
        if (active) setMessage('Não foi possível carregar os pedidos.');
      }
    }
    void load();
    return () => { active = false; };
  }, [organizationId]);

  const visible=useMemo(()=>filterOrders(orders,query,channel,status),[orders,query,channel,status]);
  if(message)return <p role="status">{message}</p>;
  return <><div className="filters"><label>Buscar<input value={query} onChange={event=>setQuery(event.target.value)}/></label>
    <label>Canal<select value={channel} onChange={event=>setChannel(event.target.value)}><option value="">Todos</option><option value="ML">Mercado Livre</option><option value="Shopee">Shopee</option></select></label>
    <label>Situação<select value={status} onChange={event=>setStatus(event.target.value)}><option value="">Todas</option>
      {Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}</select></label>
    <button disabled={visible.length>5000} title={visible.length>5000?'Refine os filtros para no máximo 5.000 pedidos.':undefined}
      onClick={()=>downloadCsv(`pedidos-${new Date().toISOString().slice(0,10)}.csv`,['pedido','canal','situacao','criado_em'],
      visible.map(order=>({pedido:order.external_order_id,canal:order.channel,situacao:labels[order.status]??order.status,criado_em:order.created_at??''})))}>Exportar CSV</button></div>
    {visible.length>5000&&<p role="alert">Refine os filtros para exportar no máximo 5.000 pedidos.</p>}
    {visible.length===0?<p>Nenhum pedido corresponde aos filtros.</p>:<div className="table-scroll"><table>
      <thead><tr><th>Pedido</th><th>Canal</th><th>Situação</th><th>Criado em</th><th>Detalhes</th></tr></thead>
      <tbody>{visible.map(order => <tr key={order.id}>
        <td>{order.external_order_id}</td><td>{order.channel === 'ML' ? 'Mercado Livre' : order.channel}</td><td>{labels[order.status]??order.status}</td>
        <td>{order.created_at?new Intl.DateTimeFormat('pt-BR',{dateStyle:'short',timeStyle:'short'}).format(new Date(order.created_at)):'—'}</td>
        <td><OrderDetails orderId={order.id} externalId={order.external_order_id} items={items}/></td>
      </tr>)}</tbody></table></div>}</>;
}
