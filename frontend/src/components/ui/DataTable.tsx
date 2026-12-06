import type { ReactNode } from 'react';

export interface Column<T> {
  key: string;
  header: ReactNode;
  render: (row: T) => ReactNode;
  align?: 'right';
  sortable?: boolean;
  width?: number | string;
}

export function DataTable<T>({ columns, rows, rowKey, onRowClick, sort, onSort, selectedKey, caption, maxHeight, card }: {
  columns: Column<T>[];
  rows: T[];
  rowKey: (r: T) => string | number;
  onRowClick?: (r: T) => void;
  sort?: { key: string; dir: 'asc' | 'desc' };
  onSort?: (key: string) => void;
  selectedKey?: string | number | null;
  caption?: string;
  maxHeight?: number | string;
  /** Card layout used instead of the table on narrow screens. */
  card?: (row: T) => ReactNode;
}) {
  return (
    <>
    {card && (
      <ul className="m-cards show-mobile" aria-label={caption}>
        {rows.map((r) => <li key={rowKey(r)}>{card(r)}</li>)}
      </ul>
    )}
    <div className={`table-wrap ${card ? 'hide-mobile' : ''}`} style={{ maxHeight }}>
      <table className="table table--nowrap">
        {caption && <caption className="visually-hidden">{caption}</caption>}
        <thead>
          <tr>
            {columns.map((c) => {
              const active = sort?.key === c.key;
              return (
                <th key={c.key} className={c.align === 'right' ? 'r' : undefined} style={{ width: c.width }}
                  aria-sort={active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}>
                  {c.sortable && onSort ? (
                    <button onClick={() => onSort(c.key)}>{c.header}{active ? (sort!.dir === 'asc' ? ' ↑' : ' ↓') : ''}</button>
                  ) : c.header}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => {
            const k = rowKey(r);
            return (
              <tr key={k} className={`${onRowClick ? 'clickable' : ''} ${selectedKey === k ? 'selected' : ''}`}
                onClick={onRowClick ? () => onRowClick(r) : undefined}
                tabIndex={onRowClick ? 0 : undefined}
                onKeyDown={onRowClick ? (e) => { if (e.key === 'Enter') onRowClick(r); } : undefined}>
                {columns.map((c) => <td key={c.key} className={c.align === 'right' ? 'r' : undefined}>{c.render(r)}</td>)}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
    </>
  );
}
