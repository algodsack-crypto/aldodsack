import { displayMoney, type OrderDetailsData } from './OrderDetails';
const labels:Record<string,string>={pending:'Pendente',authorized:'Autorizado',captured:'Capturado',partially_refunded:'Parcialmente reembolsado',
  refunded:'Reembolsado',shipped:'Enviado',delivered:'Entregue',accepted:'Aceita',rejected:'Rejeitada',paid:'Pago'};
export default function OrderTimeline({payments,shipments,refunds,events}:OrderDetailsData){return <section><h3>Linha do tempo</h3><ul>
  {events.map(row=><li key={`e-${row.id}`}>Pedido — {labels[row.status]??row.status}</li>)}
  {payments.map(row=><li key={`p-${row.id}`}>Pagamento — {labels[row.status]??row.status} — {displayMoney(row.amount_minor,row.currency)}</li>)}
  {shipments.map(row=><li key={`s-${row.id}`}>Envio — {labels[row.status]??row.status} — {row.carrier??'Transportadora'} {row.tracking_code??''}</li>)}
  {refunds.map(row=><li key={`f-${row.id}`}>Reembolso — {displayMoney(row.amount_minor,row.currency)}</li>)}</ul></section>}
