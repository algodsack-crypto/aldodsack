const labels:Record<string,string>={requested:'Solicitada',authorized:'Autorizada',in_transit:'Em trânsito',received:'Recebida',
  inspected:'Inspecionada',accepted:'Aceita',rejected:'Rejeitada'};
export default function ReturnsPanel({returns}:{returns:Array<{id:string;status:string;external_return_id:string}>}){return <section>
  <h3>Devoluções</h3>{returns.length?<ul>{returns.map(row=><li key={row.id}>{row.external_return_id} — {labels[row.status]??row.status}</li>)}</ul>
  :<p>Nenhuma devolução.</p>}</section>}
