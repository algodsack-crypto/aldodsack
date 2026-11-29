import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

import OrganizationScope from '../organizations/OrganizationScope';
import { fetchAllPages } from '../../lib/fetchAllPages';

const labels: Record<string, string> = {
  pending: 'Pendente', paid: 'Pago', shipped: 'Enviado', cancelled: 'Cancelado',
  cancellation_review: 'Cancelamento em análise', cancelled_before_dispatch: 'Cancelado antes do envio',
  return_requested: 'Aguardando devolução', return_received: 'Recebido para avaliação',
  return_sellable: 'Devolvido ao estoque', return_unsellable: 'Sem condição de venda',
};

type Order = { id: string; external_order_id: string; channel: string; status: string };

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
  const [message, setMessage] = useState('Carregando pedidos…');

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const client = supabase;
        if (!client) throw new Error();
        const data = await fetchAllPages<Order>((from, to) => client.from('orders')
          .select('id,external_order_id,channel,status').eq('organization_id', organizationId)
          .order('created_at', { ascending: false })
          .order('id').range(from, to));
        if (active) {
          setOrders(data ?? []);
          setMessage(data?.length ? '' : 'Nenhum pedido encontrado.');
        }
      } catch {
        if (active) setMessage('Não foi possível carregar os pedidos.');
      }
    }
    void load();
    return () => { active = false; };
  }, [organizationId]);

  return message ? <p role="status">{message}</p> : <table>
      <thead><tr><th>Pedido</th><th>Canal</th><th>Situação</th></tr></thead>
      <tbody>{orders.map(order => <tr key={order.id}>
        <td>{order.external_order_id}</td><td>{order.channel === 'ML' ? 'Mercado Livre' : order.channel}</td><td>{labels[order.status]}</td>
      </tr>)}</tbody>
    </table>;
}
