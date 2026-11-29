export const operationLabels: Record<string,string> = {
  adjust_in: 'Entrada', adjust_out: 'Saída', transfer: 'Transferência', damage: 'Marcar avaria',
  repair: 'Recuperar avariado', receipt: 'Recebimento', incoming: 'Prever entrada',
  in_transit: 'Despachar entrada prevista', reserve: 'Reservar', release: 'Liberar reserva',
  capture: 'Baixar reserva', sale: 'Venda',
};

export type Movement = { id: string; operation: string; variation_id: string; warehouse_id: string;
  destination_warehouse_id: string | null; quantity: number; reason: string | null; new_available: number;
  actor_id: string; cost_minor: number | null; created_at: string };

export default function StockHistory({ rows, skus, locations }: {
  rows: Movement[]; skus: Map<string,string>; locations: Map<string,string>;
}) {
  return <section><h2>Histórico de movimentações</h2>{rows.length ? <div className="table-scroll"><table>
    <thead><tr>{['Data','SKU','Depósito','Destino','Operação','Quantidade','Disponível após','Custo unitário (centavos)','Motivo','Responsável']
      .map(label => <th key={label}>{label}</th>)}</tr></thead>
    <tbody>{rows.map(m => <tr key={m.id}>
      <td>{new Date(m.created_at).toLocaleString('pt-BR')}</td><td>{skus.get(m.variation_id)}</td>
      <td>{locations.get(m.warehouse_id)}</td><td>{locations.get(m.destination_warehouse_id ?? '')}</td>
      <td>{operationLabels[m.operation] ?? m.operation}</td><td>{m.quantity}</td><td>{m.new_available}</td>
      <td>{m.cost_minor ?? '—'}</td><td>{m.reason}</td><td>{m.actor_id}</td>
    </tr>)}</tbody></table></div> : <p>Nenhuma movimentação registrada.</p>}</section>;
}
