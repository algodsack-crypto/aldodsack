export type Suggestion = { sku: string; warehouse_id: string; available: number; minimum_stock: number;
  reorder_point: number; maximum_stock: number; suggested: number };

export default function ReplenishmentPage({ rows, locations }: { rows: Suggestion[]; locations: Map<string,string> }) {
  return <section><h2>Sugestões de reposição</h2>{rows.length ? <div className="table-scroll"><table>
    <thead><tr>{['SKU','Depósito','Disponível','Mínimo','Ponto de reposição','Máximo','Comprar']
      .map(label => <th key={label}>{label}</th>)}</tr></thead>
    <tbody>{rows.map(row => <tr key={row.sku + row.warehouse_id}><td>{row.sku}</td><td>{locations.get(row.warehouse_id)}</td>
      <td>{row.available}</td><td>{row.minimum_stock}</td><td>{row.reorder_point}</td>
      <td>{row.maximum_stock}</td><td>{row.suggested}</td></tr>)}</tbody>
  </table></div> : <p>Nenhuma reposição necessária.</p>}</section>;
}
