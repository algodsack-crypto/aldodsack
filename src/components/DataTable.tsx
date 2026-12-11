import { useMemo, useState, type ReactNode } from 'react';

export type DataTableColumn<Row> = { key: string; header: string; value: (row: Row) => string | number; render?: (row: Row) => ReactNode; sortable?: boolean; filterable?: boolean };

export default function DataTable<Row>({ caption, rows, columns, rowKey, pageSize = 20 }: {
  caption: string;
  rows: Row[];
  columns: DataTableColumn<Row>[];
  rowKey: (row: Row) => string;
  pageSize?: number;
}) {
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<Record<string, string>>({});
  const [sort, setSort] = useState<{ key: string; direction: 'asc' | 'desc' } | null>(null);
  const [page, setPage] = useState(0);
  const result = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase('pt-BR');
    const filtered = rows.filter(row => {
      if (normalized && !columns.some(column => String(column.value(row)).toLocaleLowerCase('pt-BR').includes(normalized))) return false;
      return columns.every(column => !filters[column.key] || String(column.value(row)) === filters[column.key]);
    });
    if (sort) {
      const column = columns.find(item => item.key === sort.key);
      if (column) filtered.sort((left, right) => String(column.value(left)).localeCompare(String(column.value(right)), 'pt-BR', { numeric: true }) * (sort.direction === 'asc' ? 1 : -1));
    }
    return filtered;
  }, [columns, filters, query, rows, sort]);
  const maxPage = Math.max(0, Math.ceil(result.length / pageSize) - 1);
  const currentPage = Math.min(page, maxPage);
  const visible = result.slice(currentPage * pageSize, (currentPage + 1) * pageSize);

  function toggleSort(column: DataTableColumn<Row>) {
    if (!column.sortable) return;
    setSort(current => current?.key === column.key && current.direction === 'asc' ? { key: column.key, direction: 'desc' } : { key: column.key, direction: 'asc' });
  }
  return <section className="data-table table-frame" aria-label={caption}>
    <div className="table-controls toolbar">
      <label>Pesquisar na tabela<input type="search" value={query} onChange={event => { setQuery(event.target.value); setPage(0); }} /></label>
      {columns.filter(column => column.filterable).map(column => <label key={column.key}>Filtrar por {column.header}
        <select value={filters[column.key] ?? ''} onChange={event => { setFilters(current => ({ ...current, [column.key]: event.target.value })); setPage(0); }}>
          <option value="">Todos</option>
          {[...new Set(rows.map(row => String(column.value(row))))].sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true })).map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>)}
    </div>
    <div className="table-scroll" tabIndex={0} aria-label={`${caption}, rolagem horizontal`}>
      <table><caption>{caption}</caption><thead><tr>{columns.map(column => <th key={column.key} scope="col" aria-sort={sort?.key === column.key ? (sort.direction === 'asc' ? 'ascending' : 'descending') : undefined}>{column.sortable ? <button type="button" onClick={() => toggleSort(column)} aria-label={`Ordenar por ${column.header}`}>{column.header}{sort?.key === column.key ? (sort.direction === 'asc' ? ' ↑' : ' ↓') : ''}</button> : column.header}</th>)}</tr></thead>
        <tbody>{visible.map(row => <tr key={rowKey(row)}>{columns.map(column => <td key={column.key}>{column.render ? column.render(row) : column.value(row)}</td>)}</tr>)}</tbody>
      </table>
    </div>
    {!visible.length && <div className="empty-state"><strong>Nenhum resultado encontrado</strong><span>Ajuste a pesquisa ou os filtros para visualizar outros registros.</span></div>}
    {result.length > pageSize && <div className="pagination" aria-label="Paginação da tabela"><button type="button" disabled={currentPage === 0} onClick={() => setPage(value => Math.max(0, value - 1))}>Anterior</button><span>Página {currentPage + 1} de {maxPage + 1}</span><button type="button" disabled={currentPage === maxPage} onClick={() => setPage(value => Math.min(maxPage, value + 1))}>Próxima</button></div>}
  </section>;
}
