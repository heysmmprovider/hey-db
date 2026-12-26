import type { Profile, QueryResult, RunPlan, TableInfo } from './types';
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

export function tabCloseOptions(tabs: Tab[], targetId: string) {
  const index = tabs.findIndex(tab => tab.id === targetId);
  if (index < 0) return [];
  return [
    { label: 'Close tab', tabs: [tabs[index]] },
    { label: 'Close other tabs', tabs: tabs.filter(tab => tab.id !== targetId) },
    { label: 'Close tabs to the right', tabs: tabs.slice(index + 1) },
    { label: 'Close tabs to the left', tabs: tabs.slice(0, index) },
    { label: 'Close all tabs', tabs },
  ];
}

export const hasDraft = (tab: Tab) => tab.sql !== tab.original && !!tab.sql.trim();

export function unsavedChanges(tabs: Tab[], activeId: string, pendingEdits: number) {
  const drafts = tabs.filter(hasDraft).length;
  const edits = tabs.some(tab => tab.id === activeId) ? pendingEdits : 0;
  return drafts || edits ? { tabs, drafts, edits } : null;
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

export function accessMode(profile: Profile) {
  if (profile.readOnly) return 'Read-only';
  return profile.directWrites ? 'Direct writes' : 'Review writes';
}

export function runMode(profile: Profile, plan: RunPlan) {
  if (accessMode(profile) !== 'Direct writes' && (plan.writes || plan.count > 1)) return 'review';
  return plan.writes ? 'write' : 'read';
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
