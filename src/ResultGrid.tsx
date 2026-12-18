import { memo, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { KeyRound, LockKeyhole, Search, X } from 'lucide-react';
import type { CellEdit, QueryResult } from './types';
import { cellKey, matchingRows } from './data';

type Position = { row: number; column: number };
type GridProps = {
  result: QueryResult;
  edits: CellEdit[];
  onEdit: (edit: CellEdit) => void;
  disabled: boolean;
  onCopy: (row: number, column: number) => void;
  onSelect: (cell: Position | null) => void;
  finding: boolean;
  onCloseSearch: () => void;
};

function ResultGrid({ result, edits, onEdit, disabled, onCopy, onSelect, finding, onCloseSearch }: GridProps) {
  const viewport = useRef<HTMLDivElement>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<(Position & { value: string }) | null>(null);
  const [filter, setFilter] = useState('');
  const changes = useMemo(() => new Map(edits.map(e => [cellKey(e.row, e.column), e.value])), [edits]);
  useEffect(() => { if (!finding) setFilter(''); }, [finding]);
  const query = finding ? filter : '';
  const rows = useMemo(() => matchingRows(result.rows, query), [result, query]);
  const widths = useMemo(() => result.columns.map((c, i) => Math.min(320, Math.max(
    c.dataType.includes('int') ? 125 : 180, c.name.length * 8 + 72,
    ...result.rows.slice(0, 15).map(r => Math.min((r[i]?.length ?? 4) * 7 + 36, 300)),
  ))), [result]);
  const vertical = useVirtualizer({
    count: rows.length, getScrollElement: () => viewport.current, estimateSize: () => 34, overscan: 8,
    scrollMargin: 37, scrollPaddingStart: 37,
  });
  const horizontal = useVirtualizer({
    horizontal: true, count: result.columns.length, getScrollElement: () => viewport.current,
    estimateSize: i => widths[i], overscan: 2, paddingStart: 44, scrollPaddingStart: 44,
  });
  const width = Math.max(horizontal.getTotalSize(), 500);
  const select = (row: number, column: number) => {
    setSelected(cellKey(row, column));
    onSelect({ row, column });
  };
  const begin = (row: number, column: number) => {
    select(row, column);
    if (!disabled && result.columns[column].editable) {
      const key = cellKey(row, column);
      setEditing({ row, column, value: (changes.has(key) ? changes.get(key) : result.rows[row][column]) ?? '' });
    }
  };
  const focusCell = (index: number, column: number) => {
    if (index < 0 || index >= rows.length || column < 0 || column >= widths.length) return;
    vertical.scrollToIndex(index, { align: 'auto' });
    horizontal.scrollToIndex(column, { align: 'auto' });
    requestAnimationFrame(() => {
      viewport.current?.querySelector<HTMLElement>(`[data-cell="${cellKey(rows[index], column)}"]`)?.focus({ preventScroll: true });
    });
  };
  const commit = () => {
    if (editing) onEdit({ row: editing.row, column: editing.column, value: editing.value });
    setEditing(null);
  };
  const changeFilter = (value: string) => {
    setSelected(null); onSelect(null); setFilter(value);
    if (viewport.current) viewport.current.scrollTop = 0;
  };
  const closeSearch = () => { changeFilter(''); onCloseSearch(); };
  return <>
    {finding && <div className="row-search">
      <Search size={14} />
      <input autoFocus aria-label="Filter loaded rows" placeholder="Find in loaded values" value={filter}
        autoComplete="off" autoCorrect="off" spellCheck={false} autoCapitalize="none"
        onChange={e => changeFilter(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Escape') closeSearch();
          if (e.key === 'Enter' && rows.length) focusCell(0, 0);
        }} />
      <span role="status">{rows.length} of {result.rows.length} rows</span>
      <button className="icon-button" aria-label="Close result filter" onClick={closeSearch}><X size={15} /></button>
    </div>}
    <div className="grid-scroll" ref={viewport} role="grid" aria-label="Query results" aria-rowcount={rows.length + 1} aria-colcount={result.columns.length + 1}>
      <div className="grid-header" role="row" style={{ width, minWidth: '100%' }}>
        <div className="row-number header-number" role="columnheader">#</div>
        {horizontal.getVirtualItems().map(col => {
          const field = result.columns[col.index];
          return <div role="columnheader" className="grid-column" key={col.key} style={{ left: col.start, width: col.size }} title={field.name + ' · ' + field.dataType}>
            <span>{field.primaryKey && <KeyRound size={11} className="key-icon" />}{field.name}</span><small>{field.dataType}</small>
          </div>;
        })}
      </div>
      <div className="grid-body" style={{ height: vertical.getTotalSize(), width, minWidth: '100%' }}>
        {vertical.getVirtualItems().map(item => {
          const row = rows[item.index];
          return <div className="grid-row" role="row" aria-rowindex={item.index + 2} key={row}
            style={{ position: 'absolute', top: item.start - 37, height: item.size, width: '100%' }}>
            <div className="row-number" role="rowheader">{row + 1}</div>
            {horizontal.getVirtualItems().map(col => {
              const column = col.index;
              const field = result.columns[column];
              const key = cellKey(row, column);
              const changed = changes.has(key);
              const value = changed ? changes.get(key)! : result.rows[row][column];
              const isEditing = editing?.row === row && editing.column === column;
              return <div role="gridcell" data-cell={key} aria-colindex={column + 2} aria-readonly={!field.editable}
                aria-selected={selected === key} tabIndex={0} key={col.key}
                className={`grid-cell ${changed ? 'changed' : ''} ${selected === key ? 'selected' : ''} ${value === null ? 'null-value' : ''}`}
                style={{ left: col.start, width: col.size }} title={value ?? 'NULL'}
                onFocus={() => select(row, column)} onClick={() => select(row, column)} onDoubleClick={() => begin(row, column)}
                onKeyDown={e => {
                  if (isEditing) return;
                  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
                    e.preventDefault(); onCopy(row, column); return;
                  }
                  if (e.key === 'Enter' || e.key === 'F2') { e.preventDefault(); begin(row, column); return; }
                  if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
                  e.preventDefault();
                  focusCell(item.index + Number(e.key === 'ArrowDown') - Number(e.key === 'ArrowUp'),
                    column + Number(e.key === 'ArrowRight') - Number(e.key === 'ArrowLeft'));
                }}>
                {isEditing ? <input autoCorrect="off" autoCapitalize="none" spellCheck={false}
                  aria-label={`Edit ${field.name}, row ${row + 1}`} autoFocus value={editing.value}
                  onChange={e => setEditing({ ...editing, value: e.target.value })} onBlur={commit}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === 'Escape') {
                      e.preventDefault();
                      if (e.key === 'Enter') commit(); else setEditing(null);
                      focusCell(item.index, column);
                    }
                    e.stopPropagation();
                  }} /> : <>
                  <span>{value === null ? 'NULL' : value === '' ? <span className="empty-value">empty string</span> : value}</span>
                  {!field.editable && field.primaryKey && <LockKeyhole size={10} className="cell-lock" />}
                </>}
              </div>;
            })}
          </div>;
        })}
      </div>
      {!rows.length && <div className="no-rows">{query ? 'No loaded rows match this filter.' : 'No rows matched this query.'}</div>}
    </div>
  </>;
}

export default memo(ResultGrid);
