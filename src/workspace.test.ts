import { matchingRows } from './data';
import { expect, test } from 'vitest';
import { demoProfile } from './api';
import { cachedResult, runInput, sameDestination, tableTab } from './workspace';

const table = { oid: 4, name: 'the"table', schema: 'store', kind: 'r', columns: [], visible: true };

test('only reuses table tabs for the same database with untouched SQL', () => {
  const tab = tableTab([], 'a', table);
  expect(tab.sql).toContain('"store"."the""table"');
  expect(tableTab([tab], 'a', table)).toBe(tab);
  expect(tableTab([tab], 'b', table).id).not.toBe(tab.id);
  expect(tableTab([{ ...tab, sql: 'SELECT 42' }], 'a', table).id).not.toBe(tab.id);
});

test('selection, cursor, and explicit Run all are distinct', () => {
  const doc = { sql: 'SELECT 1;   DELETE FROM x;', from: 0, to: 9 };
  expect(runInput(doc, false)).toEqual({ sql: 'SELECT 1;', cursor: null });
  expect(runInput({ ...doc, from: 2, to: 2 }, false)).toEqual({ sql: doc.sql, cursor: 2 });
  expect(runInput(doc, true)).toEqual({ sql: doc.sql, cursor: null });
  expect(() => runInput({ ...doc, from: 9, to: 11 }, false)).toThrow(/Select SQL/);
});

test('edits to the destination require a fresh password', () => {
  expect(sameDestination({ ...demoProfile, tls: 'verify-full' }, { ...demoProfile, tls: 'require' })).toBe(false);
  for (const change of [{ host: 'another' }, { port: 6543 }, { database: 'staging' }, { username: 'admin' }, { tls: 'verify-full' as const }]) {
    expect(sameDestination(demoProfile, { ...demoProfile, ...change })).toBe(false);
  }
  expect(sameDestination(demoProfile, { ...demoProfile, readOnly: true })).toBe(true);
});

test('a replaced snapshot is view-only until refreshed', () => {
  const result = { id: 'one', table: 't', elapsedMs: 1, truncated: false, readOnlyReason: null, rows: [['a']], affectedRows: 1,
    columns: [{ editable: true, name: 'x', dataType: 'text', primaryKey: false }] };
  expect(cachedResult(result, 'two').columns[0].editable).toBe(false);
  expect(cachedResult(result, 'one')).toBe(result);
});

test('filtering retains the original row numbers for subsequent edits', () => {
  const rows = [['1', 'A'], ['2', null], ['3', 'Apple'], ['4', 'Pineapple']];
  expect(matchingRows(rows, ' APPLE ')).toEqual([2, 3]);
  expect(matchingRows(rows, 'null')).toEqual([1]);
  expect(matchingRows(rows, '')).toEqual([0, 1, 2, 3]);
});
