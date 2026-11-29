export type OrderItem={order_id:string;variation_id:string;warehouse_id:string;quantity:number};

export default function OrderDetails({orderId,externalId,items}:{orderId:string;externalId:string;items:OrderItem[]}){
  const lines=items.filter(item=>item.order_id===orderId);
  return <details><summary aria-label={`Ver itens de ${externalId}`}>Ver itens</summary>
    {lines.length?<ul>{lines.map(item=><li key={`${item.variation_id}:${item.warehouse_id}`}>
      {item.variation_id} — {item.quantity} unidade(s) — depósito {item.warehouse_id}
    </li>)}</ul>:<p>Itens ainda não disponíveis.</p>}</details>;
}
