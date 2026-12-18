import type { Profile, QueryResult, TableInfo } from './types';
import { quoteIdentifier } from './data';

export type Tab = {
  id: string;
  profileId: string;
  name: string;
  sql: string;
  original: string;
  table?: TableInfo;
};

export function createTab(profileId: string, name: string, sql = '', table?: TableInfo): Tab {
  return { id: crypto.randomUUID(), profileId, name, sql, original: sql, table };
}

export function tableTab(tabs: Tab[], profileId: string, table: TableInfo): Tab {
  const sql = `SELECT *\nFROM ${quoteIdentifier(table.schema)}.${quoteIdentifier(table.name)}\nLIMIT 1000;`;
  return tabs.find(t => t.profileId === profileId && t.table?.oid === table.oid && t.sql === sql)
    ?? createTab(profileId, table.name, sql, table);
}

export function sameDestination(a: Profile, b: Profile) {
  return a.host === b.host && a.port === b.port && a.username === b.username
    && a.database === b.database && a.tls === b.tls;
}

export type EditorInput = { sql: string; from: number; to: number };

export function runInput({ sql, from, to }: EditorInput, all: boolean) {
  if (!all && from !== to) {
    const selection = sql.slice(from, to);
    if (!selection.trim()) throw new Error('Select SQL to run, or place the cursor inside a statement.');
    return { sql: selection, cursor: null };
  }
  if (!sql.trim()) throw new Error('Write a query or open a table to get started.');
  return { sql, cursor: all ? null : from };
}

export function cachedResult(result: QueryResult, latestId?: string): QueryResult {
  if (result.id === latestId || result.readOnlyReason) return result;
  return { ...result, columns: result.columns.map(column => ({ ...column, editable: false })),
    readOnlyReason: 'Previous result. Refresh to load current values before editing.' };
}
