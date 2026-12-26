import { matchingRows } from './data';
import { expect, test } from 'vitest';
import { demoProfile } from './api';
import { accessMode, cachedResult, createTab, runInput, runMode, sameDestination, tabCloseOptions, tableTab, unsavedChanges } from './workspace';

const table = { oid: 4, name: 'the"table', schema: 'store', kind: 'r', columns: [], visible: true };

test('tab actions use the clicked tab and visible order, even with repeated names across connections', () => {
  const left = tableTab([], 'a', table);
  const target = tableTab([], 'b', table);
  const right = createTab('a', 'Query 1');
  const tabs = [left, target, right];
  const options = (id: string) => Object.fromEntries(tabCloseOptions(tabs, id).map(o => [o.label, o.tabs]));
  expect(options(target.id)).toEqual({
    'Close tab': [target],
    'Close other tabs': [left, right],
    'Close tabs to the right': [right],
    'Close tabs to the left': [left],
    'Close all tabs': tabs,
  });
  expect(options(left.id)['Close tabs to the left']).toEqual([]);
  expect(options(right.id)['Close tabs to the right']).toEqual([]);
  expect(tabCloseOptions([target], target.id).filter(o => o.tabs.length).map(o => o.label)).toEqual(['Close tab', 'Close all tabs']);
  expect(tabCloseOptions(tabs, 'missing')).toEqual([]);
});

test('bulk close warns once for affected drafts and only counts edits if the active tab closes', () => {
  const draft = { ...createTab('a', 'Query 1'), sql: 'SELECT 1' };
  const active = tableTab([], 'b', table);
  const other = createTab('b', 'Query 2');
  expect(unsavedChanges([other], active.id, 3)).toBeNull();
  expect(unsavedChanges([active], active.id, 0)).toBeNull();
  expect(unsavedChanges([draft, other], active.id, 3)).toMatchObject({ drafts: 1, edits: 0 });
  expect(unsavedChanges([active], active.id, 3)).toMatchObject({ drafts: 0, edits: 3 });
  const tabs = [draft, { ...active, sql: 'SELECT 2' }, other];
  expect(unsavedChanges(tabs, active.id, 3)).toEqual({ tabs, drafts: 2, edits: 3 });
});

test('direct execution is opt-in per connection and cannot override read-only access', () => {
  const review = demoProfile;
  const direct = { ...review, directWrites: true };
  const readOnly = { ...direct, readOnly: true };
  const write = { sql: 'UPDATE t SET v=2 WHERE id=1', count: 1, writes: true, warning: null };
  const script = { sql: 'BEGIN; DELETE FROM t; COMMIT', count: 3, writes: true, warning: 'No WHERE clause' };
  expect(accessMode(readOnly)).toBe('Read-only');
  expect(accessMode(review)).toBe('Review writes');
  expect(accessMode(direct)).toBe('Direct writes');
  expect(sameDestination(direct, review)).toBe(true);
  for (const plan of [write, script]) {
    expect(runMode(review, plan)).toBe('review');
    expect(runMode(readOnly, plan)).toBe('review');
    expect(runMode(direct, plan)).toBe('write');
  }
});

test('direct mode keeps read queries and read-only scripts in read-only transactions', () => {
  const read = { sql: 'SELECT 1', count: 1, writes: false, warning: null };
  const script = { ...read, sql: 'SELECT 1; SELECT 2', count: 2 };
  const direct = { ...demoProfile, directWrites: true };
  expect(runMode(direct, read)).toBe('read');
  expect(runMode(direct, script)).toBe('read');
  expect(runMode(demoProfile, read)).toBe('read');
  expect(runMode(demoProfile, script)).toBe('review');
});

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
