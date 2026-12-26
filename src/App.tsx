import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Copy, LockOpen, Monitor, SearchX, ShieldAlert, ArrowDownToLine, ArrowRight, CheckCheck, ChevronDown, ChevronRight, CircleHelp, Database, KeyRound, LayoutPanelLeft, LoaderCircle, LockKeyhole, Moon, Play, Plug, Plus, RefreshCw, Search, Settings2, ShieldCheck, Square, Sun, Table2, Trash2, Undo2, X } from 'lucide-react';
import type { ReactNode } from 'react';
import { api, DEMO_ID, demoProfile, desktop } from './api';
import { DEFAULT_SQL, stageEdit, exportData, type ExportFormat } from './data';
import type { CellEdit, PlannedUpdate, Profile, QueryResult, RunPlan, ScriptResult, TableDetails, TableInfo } from './types';
import { accessMode, cachedResult, createTab, hasDraft, runInput, runMode, sameDestination, tableTab, unsavedChanges, type Tab } from './workspace';
import TabBar from './TabBar';
import SqlEditor from './SqlEditor';
import type { EditorHandle } from './SqlEditor';
import ResultGrid from './ResultGrid';
import { version as appVersion } from '../package.json';

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const modeInfo = {
  'Read-only': { style: 'protected', text: 'PostgreSQL blocks ordinary writes to stored data.' },
  'Review writes': { style: 'writable', text: 'Review SQL writes and staged cell edits before applying them.' },
  'Direct writes': { style: 'direct', text: 'SQL runs without confirmation, even DROP and DELETE. Click Apply changes or press ⌘S to save staged edits immediately.' },
};
const tlsStatus = { 'verify-full': 'Verified TLS', require: 'Unverified TLS', disable: 'No TLS' };
type TabCache = { result: QueryResult; details: TableDetails | null; table: TableInfo | null; refreshSql: string; execution: ScriptResult | null };

function Dialog({ title, onClose, children, wide = false, busy = false }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean; busy?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} className={`dialog ${wide ? 'wide-dialog' : ''}`} onCancel={e => { e.preventDefault(); if (!busy) onClose(); }} aria-label={title}>
    <div className="dialog-heading"><h2>{title}</h2><button className="icon-button" aria-label="Close dialog" disabled={busy} onClick={onClose}><X size={18} /></button></div>{children}
  </dialog>;
}

type ConnectionDialogProps = {
  existing?: Profile;
  hasUnsavedChanges: boolean;
  pendingEdits: boolean;
  onClose: () => void;
  onConnect: (profile: Profile, password: string | undefined) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
};

function ConnectionDialog({ existing, hasUnsavedChanges, pendingEdits, onClose, onConnect, onDelete }: ConnectionDialogProps) {
  const [profile, setProfile] = useState<Profile>(existing ?? { id: crypto.randomUUID(), name: '', host: 'localhost', port: 5432, database: 'postgres', username: '', tls: 'verify-full', readOnly: true, directWrites: false, rememberPassword: false });
  const [password, setPassword] = useState(''); const [touched, setTouched] = useState(false); const [busy, setBusy] = useState(false); const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const mode = accessMode(profile);
  const changedTarget = existing && !sameDestination(existing, profile);
  const canReuse = existing?.rememberPassword && profile.rememberPassword && !changedTarget;
  const field = (key: keyof Profile, value: string | number | boolean) => {
    const next = { ...profile, [key]: value };
    if (!sameDestination(profile, next)) {
      if (password) { setPassword(''); setTouched(false); }
      // Never carry a saved opt-out over to another database.
      if (existing && profile.directWrites) { next.directWrites = false; next.readOnly = true; }
    }
    setProfile(next);
  };
  const submit = async (action: () => Promise<void>) => {
    setBusy(true); setError('');
    try { await action(); onClose(); }
    catch (err) { setError(message(err)); }
    finally { setBusy(false); }
  };
  if (existing && confirmDelete) {
    const cancel = () => { setError(''); setConfirmDelete(false); };
    return <Dialog key="delete" title="Delete saved connection?" onClose={cancel} busy={busy}>
      <div className="dialog-copy delete-copy">
        <p>This closes the tabs for <strong>{existing.name}</strong> and removes the connection{existing.rememberPassword && ' and its saved password'} from this computer. The PostgreSQL database and its data will stay intact.</p>
        <code>{existing.username}@{existing.host}:{existing.port}/{existing.database} · {tlsStatus[existing.tls]}</code>
        {hasUnsavedChanges && <p className="risk-note"><AlertTriangle size={17} />Unsaved SQL drafts and pending cell edits for this connection will be lost.</p>}
      </div>
      {error && <div className="form-error" role="alert">{error}</div>}
      <div className="dialog-footer">
        <button className="secondary-button" disabled={busy} onClick={cancel}>Cancel</button>
        <button className="danger-button" disabled={busy} onClick={() => void submit(() => onDelete(existing.id))}>
          {busy ? <LoaderCircle size={15} className="spin" /> : <Trash2 size={15} />}{busy ? 'Deleting…' : 'Delete connection'}
        </button>
      </div>
    </Dialog>;
  }
  return <Dialog title={existing ? 'Connection settings' : 'New connection'} onClose={onClose} busy={busy}>
    <div className="connection-intro"><span className="database-badge"><Database size={23} /></span><div><strong>PostgreSQL</strong><p>A direct connection from your computer.</p></div></div>
    <form onSubmit={e => {
      e.preventDefault();
      if (pendingEdits) return;
      void submit(() => onConnect({ ...profile, id: changedTarget ? crypto.randomUUID() : profile.id, name: profile.name.trim() || profile.database }, canReuse && !touched ? undefined : password));
    }}>
      <fieldset disabled={busy}>
        <label>Connection name<input autoCorrect="off" autoCapitalize="none" spellCheck={false} autoFocus placeholder="e.g. Local development" value={profile.name} onChange={e => field('name', e.target.value)} /></label>
        <div className="form-row host-row"><label>Host<input autoCorrect="off" autoCapitalize="none" spellCheck={false} required value={profile.host} onChange={e => field('host', e.target.value)} /></label><label>Port<input autoCorrect="off" autoCapitalize="none" spellCheck={false} required type="number" min="1" max="65535" value={profile.port} onChange={e => field('port', Number(e.target.value))} /></label></div>
        <label>Database<input autoCorrect="off" autoCapitalize="none" spellCheck={false} required value={profile.database} onChange={e => field('database', e.target.value)} /></label>
        <div className="form-row"><label>Username<input autoCorrect="off" autoCapitalize="none" spellCheck={false} required placeholder="Database user" value={profile.username} onChange={e => field('username', e.target.value)} autoComplete="off" /></label><label>Password<input autoCorrect="off" autoCapitalize="none" spellCheck={false} type="password" required={!!(!canReuse && existing?.rememberPassword)} value={password} placeholder={canReuse ? 'Use saved password' : 'Password'} onChange={e => { setTouched(true); setPassword(e.target.value); }} autoComplete="off" /></label></div>
        <label className="transport-security">Transport security<select value={profile.tls} onChange={e => field('tls', e.target.value)}>
          <option value="verify-full">TLS · Verify certificate and hostname</option>
          <option value="require">TLS · Skip certificate verification</option>
          <option value="disable">No TLS · Unencrypted</option>
        </select></label>
        {profile.tls === 'require' && <p className="target-note">Traffic is encrypted, but the server’s identity is unverified. Only use this on a trusted network.</p>}
        {profile.tls === 'disable' && <p className="target-note">No encryption or server verification. Use only for trusted local development.</p>}
        <label className="check-label"><input autoCorrect="off" autoCapitalize="none" spellCheck={false} type="checkbox" checked={profile.rememberPassword} onChange={e => field('rememberPassword', e.target.checked)} />Remember password in the system keychain</label>
        <label className={`access-choice ${modeInfo[mode].style}`}>
          <span>{profile.readOnly ? <LockKeyhole size={15} /> : <LockOpen size={15} />}<strong>Access mode</strong></span>
          <select aria-label="Access mode" aria-describedby="access-description" value={mode}
            onChange={e => setProfile({ ...profile, readOnly: e.target.value === 'Read-only', directWrites: e.target.value === 'Direct writes' })}>
            {Object.keys(modeInfo).map(name => <option key={name}>{name}</option>)}
          </select>
          <small id="access-description">{modeInfo[mode].text}</small>
        </label>
        {changedTarget && <p className="target-note">This destination will be saved as a new connection to keep existing tabs on their original database.{existing.rememberPassword && ' Enter its password again.'}</p>}
        {pendingEdits && <p className="target-note">Apply or discard your pending cell edits before connecting.</p>}
      </fieldset>
      {error && <div className="form-error" role="alert">{error}</div>}
      {!desktop && <div className="form-error">Real connections are available in the desktop app. Use the demo in this browser preview.</div>}
      <div className="dialog-footer">
        {existing
          ? <button type="button" className="danger-button" disabled={busy} onClick={() => { setError(''); setConfirmDelete(true); }}><Trash2 size={15} />Delete connection</button>
          : <span><ShieldCheck size={13} /> Stored only on this computer</span>}
        <button className="primary-button" disabled={busy || !desktop || pendingEdits} type="submit">{busy ? <LoaderCircle size={15} className="spin" /> : <Plug size={15} />}{busy ? 'Connecting…' : 'Connect & save'}</button>
      </div>
    </form>
  </Dialog>;
}

export default function App() {
  const [profiles, setProfiles] = useState<Profile[]>([]); const [active, setActive] = useState<Profile | null>(null);
  const [tableCache, setTableCache] = useState<Record<string, TableInfo[]>>({});
  const tables = useMemo(() => active ? tableCache[active.id] ?? [] : [], [active, tableCache]);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [connected, setConnected] = useState<Set<string>>(new Set());
  const sessions = useRef(new Set<string>());
  const [refreshing, setRefreshing] = useState(false); const [filter, setFilter] = useState(''); const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [tabs, setTabs] = useState<Tab[]>([]);
  const [tabId, setTabId] = useState('');
  const [quit, setQuit] = useState<(() => void) | null>(null);
  const [closing, setClosing] = useState<ReturnType<typeof unsavedChanges>>(null);
  const [selectedSql, setSelectedSql] = useState(false);
  const [plan, setPlan] = useState<RunPlan | null>(null);
  const [confirmedName, setConfirmedName] = useState('');
  const [planning, setPlanning] = useState(false);
  const tabCache = useRef(new Map<string, TabCache>());
  const latestResults = useRef(new Map<string, string>());
  const nextNumber = useRef(1);
  const search = useRef<HTMLInputElement>(null);
  const [result, setResult] = useState<QueryResult | null>(null); const [details, setDetails] = useState<TableDetails | null>(null); const [selectedTable, setSelectedTable] = useState<TableInfo | null>(null);
  const [execution, setExecution] = useState<ScriptResult | null>(null);
  const [edits, setEdits] = useState<CellEdit[]>([]); const [cell, setCell] = useState<{ row: number; column: number } | null>(null);
  const [busy, setBusy] = useState(false); const [applying, setApplying] = useState(false); const [operation, setOperation] = useState<string | null>(null);
  const [error, setError] = useState(''); const [notice, setNotice] = useState(''); const [view, setView] = useState<'results' | 'structure'>('results');
  const [connectionDialog, setConnectionDialog] = useState<{ existing?: Profile } | null>(null);
  const [review, setReview] = useState<PlannedUpdate[] | null>(null); const [reviewError, setReviewError] = useState(''); const [discard, setDiscard] = useState<(() => void) | null>(null);
  const [sidebar, setSidebar] = useState(true); const [help, setHelp] = useState(false);
  const [appearance, setAppearance] = useState(() => localStorage.getItem('heydb.appearance') || 'system');
  const [exportFormat, setExportFormat] = useState<ExportFormat>(() => { const saved = localStorage.getItem('heydb.exportFormat'); return saved === 'json' || saved === 'tsv' ? saved : 'csv'; });
  const [finding, setFinding] = useState(false);
  const [exportMenu, setExportMenu] = useState(false);
  const [exportSettings, setExportSettings] = useState(false);
  const exportControls = useRef<HTMLDivElement>(null);
  useEffect(() => { localStorage.setItem('heydb.exportFormat', exportFormat); }, [exportFormat]);
  useEffect(() => {
    const close = (e: PointerEvent) => { if (!exportControls.current?.contains(e.target as Node)) { setExportMenu(false); setExportSettings(false); } };
    const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') { setExportMenu(false); setExportSettings(false); } };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape); };
  }, []);
  const [editorHeight, setEditorHeight] = useState(() => Math.max(130, Math.min(290, Number(localStorage.getItem('heydb.editorHeight')) || Math.round(window.innerHeight * .28))));
  const editor = useRef<EditorHandle>(null); const lastSql = useRef(''); const inFlight = useRef(false);
  useEffect(() => { localStorage.setItem('heydb.editorHeight', String(editorHeight)); }, [editorHeight]);
  const locked = busy || applying || refreshing || planning;
  const currentTab = tabs.find(t => t.id === tabId);
  const drafts = tabs.filter(hasDraft).length;
  useEffect(() => { api.profiles().then(setProfiles).catch(err => setError(message(err))); }, []);
  useEffect(() => { document.documentElement.dataset.theme = appearance; document.documentElement.style.colorScheme = appearance === 'system' ? 'light dark' : appearance; localStorage.setItem('heydb.appearance', appearance); }, [appearance]);
  useEffect(() => { const fn = (e: BeforeUnloadEvent) => { if (edits.length || drafts) { e.preventDefault(); e.returnValue = ''; } }; window.addEventListener('beforeunload', fn); return () => window.removeEventListener('beforeunload', fn); }, [edits.length, drafts]);
  useEffect(() => {
    if (!desktop) return;
    let disposed = false; let unsubscribe: (() => void) | undefined;
    void import('@tauri-apps/api/window').then(async ({ getCurrentWindow }) => {
      const window = getCurrentWindow();
      const stop = await window.onCloseRequested(event => {
        if (locked || inFlight.current) { event.preventDefault(); setError('Finish or cancel the current operation before closing the window.'); }
        else if (edits.length || drafts) {
          event.preventDefault();
          if (!document.querySelector('dialog[open]')) setQuit(() => () => { void window.destroy(); });
        }
      });
      if (disposed) stop(); else unsubscribe = stop;
    });
    return () => { disposed = true; unsubscribe?.(); };
  }, [edits.length, drafts, locked]);
  const guard = (action: () => void) => { if (locked || inFlight.current) return; if (edits.length) setDiscard(() => action); else action(); };
  const resetResult = () => { setFinding(false); setResult(null); setExecution(null); lastSql.current = ''; setEdits([]); setCell(null); setDetails(null); setSelectedTable(null); setError(''); setNotice(''); setView('results'); };
  const ensureConnected = useCallback(async (profile: Profile) => {
    if (profile.id === DEMO_ID || sessions.current.has(profile.id)) return;
    try { await api.connect(profile); }
    catch (err) {
      if (/password|authentication|credential/i.test(message(err))) setConnectionDialog({ existing: profile });
      throw err;
    }
    sessions.current.add(profile.id); setConnected(new Set(sessions.current));
  }, []);
  const loadTables = async (profile: Profile) => {
    if (inFlight.current) return;
    inFlight.current = true; setRefreshing(true); setError('');
    try { await ensureConnected(profile); const loaded = await api.tables(profile.id); setTableCache(cache => ({ ...cache, [profile.id]: loaded })); }
    catch (err) { setError(message(err)); }
    finally { inFlight.current = false; setRefreshing(false); }
  };
  const profileFor = (id: string) => id === DEMO_ID ? demoProfile : profiles.find(p => p.id === id);
  const blank = (profile: Profile) => createTab(profile.id, 'Query ' + nextNumber.current++);
  const openTab = (tab: Tab, profile: Profile, { fresh = false, closingCurrent = false } = {}) => {
    if (profile.id !== tab.profileId) return;
    setActive(profile);
    setExpanded(current => new Set(current).add(profile.id));
    if (tab.id === tabId && !fresh) return;
    const cache = tabCache.current;
    if (!closingCurrent && currentTab && result && currentTab.id !== tab.id && (!fresh || currentTab.profileId !== profile.id)) {
      cache.set(currentTab.id, { result, details, table: selectedTable, refreshSql: lastSql.current, execution });
      if (cache.size > 5) cache.delete(cache.keys().next().value!);
    }
    const saved = cache.get(tab.id);
    cache.delete(tab.id);
    resetResult();
    setSelectedSql(false);
    if (!fresh && saved) {
      setResult(cachedResult(saved.result, latestResults.current.get(profile.id)));
      setDetails(saved.details); setExecution(saved.execution); setSelectedTable(saved.table);
      lastSql.current = saved.refreshSql;
    } else {
      setSelectedTable(tab.table ?? null);
    }
    if (!tabs.some(t => t.id === tab.id)) setTabs(current => [...current, tab]);
    setTabId(tab.id);
  };
  const selectDatabase = (profile: Profile, fresh = false) => {
    const tab = currentTab?.profileId === profile.id ? currentTab : tabs.find(t => t.profileId === profile.id);
    openTab(tab ?? blank(profile), profile, { fresh });
  };
  const closeTabs = (removed: Tab[]) => {
    const ids = new Set(removed.map(tab => tab.id));
    const rest = tabs.filter(t => !ids.has(t.id));
    if (ids.has(tabId)) {
      const index = tabs.findIndex(t => t.id === tabId);
      const next = tabs.slice(index + 1).find(t => !ids.has(t.id)) ?? rest.at(-1);
      if (next) openTab(next, profileFor(next.profileId)!, { closingCurrent: true });
      else { setActive(null); setTabId(''); resetResult(); }
    }
    for (const id of ids) {
      tabCache.current.delete(id);
      editor.current?.forget(id);
    }
    setTabs(rest);
    setClosing(null);
  };
  const requestClose = (removed: Tab[]) => {
    if (locked || inFlight.current || !removed.length) return;
    const pending = unsavedChanges(removed, tabId, edits.length);
    if (pending) setClosing(pending);
    else closeTabs(removed);
  };
  const deleteConnection = async (id: string) => {
    if (inFlight.current) throw new Error('Wait for the current operation to finish.');
    inFlight.current = true;
    try {
      await api.deleteProfile(id);
      closeTabs(tabs.filter(tab => tab.profileId === id));
      sessions.current.delete(id);
      setConnected(new Set(sessions.current));
      latestResults.current.delete(id);
      setTableCache(cache => { const next = { ...cache }; delete next[id]; return next; });
      setExpanded(current => { const next = new Set(current); next.delete(id); return next; });
      setCollapsed(current => new Set([...current].filter(key => !key.startsWith(id + ':'))));
      setProfiles(current => current.filter(p => p.id !== id));
    } finally { inFlight.current = false; }
  };
  const run = async (sql: string, profile = active, ignoreEdits = false, table?: TableInfo, allowWrites = false) => {
    if (!profile || inFlight.current || !sql.trim()) return false;
    if (edits.length && !ignoreEdits) { setError('Apply or discard your pending changes first.'); return; }
    const operationId = crypto.randomUUID(); inFlight.current = true; setBusy(true); setFinding(false); setOperation(operationId); setError(''); setNotice(''); setCell(null); setExecution(null);
    try {
      await ensureConnected(profile);
      latestResults.current.delete(profile.id);
      const data = await api.query(profile.id, sql, operationId, allowWrites);
      if (data.result) latestResults.current.set(profile.id, data.result.id);
      lastSql.current = data.refreshSql ?? ''; setExecution(data); setResult(data.result); setEdits([]); setView('results');
      if (data.error) setError(data.error);
      else if (data.totalStatements > 1) setNotice(`${data.statements.filter(s => s.committed).length} of ${data.totalStatements} statements committed. Showing the last result.`);
      else if (data.result && !data.result.columns.length) setNotice(`Statement completed · ${data.result.affectedRows} ${data.result.affectedRows === 1 ? 'row' : 'rows'} affected`);
      try {
        const loaded = await api.tables(profile.id); setTableCache(cache => ({ ...cache, [profile.id]: loaded }));
        const inspected = table ?? (profile.id === active?.id ? selectedTable : null);
        if (inspected) {
          const current = loaded.find(item => item.oid === inspected.oid);
          setSelectedTable(current ?? null); setDetails(current ? await api.details(profile.id, current.oid) : null);
        }
      } catch (err) { setError(previous => [previous, `Could not refresh schema: ${message(err)}`].filter(Boolean).join(' ')); }
      return !data.error;
    }
    catch (err) { setError(message(err)); setResult(null); lastSql.current = ''; return false; }
    finally { inFlight.current = false; setBusy(false); setOperation(null); }
  };

  const requestRun = async (all = false) => {
    if (!active || active.id !== currentTab?.profileId || locked || inFlight.current || plan) return;
    if (edits.length) { setError('Apply or discard your pending changes first.'); return; }
    const input = editor.current?.read();
    if (!input) return;
    let prepared: RunPlan;
    inFlight.current = true;
    setPlanning(true); setError(''); setNotice('');
    try {
      const { sql, cursor } = runInput(input, all);
      prepared = await api.plan(active.id, sql, cursor);
    } catch (err) {
      setError(message(err)); return;
    } finally {
      inFlight.current = false; setPlanning(false);
    }
    const mode = runMode(active, prepared);
    if (mode === 'review') {
      setConfirmedName('');
      setPlan(prepared);
      return;
    }
    await run(prepared.sql, active, false, undefined, mode === 'write');
  };
  const connect = async (profile: Profile, password?: string) => {
    if (inFlight.current) throw new Error('Wait for the running query.');
    await api.connect(profile, password);
    try { await api.saveProfile(profile, password); } catch (err) { await api.disconnect(profile.id); sessions.current.delete(profile.id); setConnected(new Set(sessions.current)); throw err; }
    sessions.current.add(profile.id); setConnected(new Set(sessions.current));
    setProfiles(await api.profiles());
    latestResults.current.delete(profile.id);
    for (const t of tabs) if (t.profileId === profile.id) tabCache.current.delete(t.id);
    selectDatabase(profile, true);
    await loadTables(profile);
    setNotice('Connected to ' + profile.name);
  };
  const enterDemo = async () => {
    openTab(createTab(DEMO_ID, 'Active products', DEFAULT_SQL), demoProfile);
    await loadTables(demoProfile);
    await run(DEFAULT_SQL, demoProfile, true);
  };
  const browse = (table: TableInfo, profile: Profile) => guard(() => {
    const tab = tableTab(tabs, profile.id, table);
    openTab(tab, profile);
    setSelectedTable(table); setDetails(null);
    void run(tab.sql, profile, true, table);
  });
  const stage = useCallback((edit: CellEdit) => { if (result && !locked && result.columns[edit.column]?.editable) { setEdits(current => stageEdit(current, result, edit)); setNotice(''); } }, [result, locked]);
  const direct = active && accessMode(active) === 'Direct writes';
  const saveEdits = async () => {
    if (!active || !result || !edits.length || locked || inFlight.current) return;
    if (direct) return apply();
    inFlight.current = true;
    setPlanning(true);
    try { setReview(await api.preview(active.id, result.id, edits)); setReviewError(''); } catch (err) { setError(message(err)); }
    finally { inFlight.current = false; setPlanning(false); }
  };
  const apply = async () => {
    if (!active || !result || !edits.length || locked || inFlight.current) return;
    setApplying(true); setReviewError(''); setError('');
    try {
      const count = await api.apply(active.id, result.id, edits);
      setEdits([]); setReview(null);
      latestResults.current.delete(active.id);
      const summary = `${count} row${count === 1 ? '' : 's'} updated.`;
      if (!lastSql.current) {
        resetResult();
        setNotice(summary + ' Run your query again to see the new values.');
        return;
      }
      const refreshed = await run(lastSql.current, active, true);
      if (refreshed) setNotice(summary);
      else setError(reason => `${summary} Refresh failed. ${reason}`);
    } catch (err) {
      if (review) setReviewError(message(err));
      else setError(message(err));
    }
    finally { setApplying(false); }
  };
  const copyCell = async (row: number, column: number) => {
    if (!result) return;
    const edit = edits.find(e => e.row === row && e.column === column);
    const value = edit ? edit.value : result.rows[row][column];
    try {
      await navigator.clipboard.writeText(value ?? 'NULL');
      setNotice('Cell copied.');
    } catch (err) { setError(message(err)); }
  };
  const exportResults = async (destination: 'file' | 'clipboard') => {
    if (!result) return;
    setExportMenu(false);
    try {
      const data = exportData(result, exportFormat);
      if (destination === 'clipboard') { await navigator.clipboard.writeText(data.text); }
      else if (desktop) {
        const { save } = await import('@tauri-apps/plugin-dialog'); const { writeTextFile } = await import('@tauri-apps/plugin-fs');
        const path = await save({ defaultPath: `query-results.${exportFormat}`, filters: [{ name: exportFormat.toUpperCase(), extensions: [exportFormat] }] });
        if (!path) return;
        await writeTextFile(path, data.text);
      } else {
        const url = URL.createObjectURL(new Blob([data.text], { type: data.mime })); const link = document.createElement('a');
        link.href = url; link.download = `query-results.${exportFormat}`; link.click(); setTimeout(() => URL.revokeObjectURL(url), 1000);
      }
      setNotice(`${destination === 'clipboard' ? 'Copied' : 'Saved'} loaded results as ${exportFormat.toUpperCase()}. Pending edits are excluded.`);
    } catch (err) { setError(message(err)); }
  };
  const newTab = () => guard(() => {
    if (!active) return;
    openTab(blank(active), active);
    requestAnimationFrame(() => editor.current?.focus());
  });
  const pendingRows = new Set(edits.map(e => e.row)).size;
  const serverMessages = execution?.statements.reduce((count, statement) => count + statement.messages.length, 0) ?? 0;
  const switchTheme = () => setAppearance(value => value === 'system' ? 'dark' : value === 'dark' ? 'light' : 'system');
  useEffect(() => {
    const fn = (event: KeyboardEvent) => {
      if (document.querySelector('dialog[open]') || !(event.metaKey || event.ctrlKey)) return;
      if (event.key.toLowerCase() === 's') { event.preventDefault(); void saveEdits(); }
      if (event.key.toLowerCase() === 'f' && view === 'results' && result?.rows.length && !(event.target as HTMLElement)?.closest('.sql-editor')) {
        event.preventDefault(); setFinding(true);
        requestAnimationFrame(() => document.querySelector<HTMLInputElement>('.row-search input')?.select());
      }
      if (event.key.toLowerCase() === 'k') {
        event.preventDefault(); setSidebar(true);
        requestAnimationFrame(() => { search.current?.focus(); search.current?.select(); });
      }
    };
    window.addEventListener('keydown', fn);
    return () => window.removeEventListener('keydown', fn);
  });

  const cannotRun = locked || !currentTab?.sql.trim() || !!edits.length;
  const demo = active?.id === DEMO_ID;
  const target = active ? `${active.username}@${active.host}:${active.port}/${active.database}` : '';
  const blocked = active?.readOnly && plan?.writes;
  const needle = filter.trim().toLowerCase();
  const connections = [...profiles, ...(tableCache[DEMO_ID] || demo ? [demoProfile] : [])];
  const connectSaved = (profile: Profile) => guard(() => { selectDatabase(profile); void loadTables(profile); });
  return <div className={`app ${sidebar ? '' : 'sidebar-hidden'} ${!desktop ? 'browser-preview' : ''}`}>
    <header className="titlebar" data-tauri-drag-region>
      {!desktop && <div className="traffic-lights" aria-hidden="true"><i /><i /><i /></div>}
      <span className="wordmark" data-tauri-drag-region>hey db<span className="wordmark-dot">.</span></span>
      <div className="window-title" data-tauri-drag-region><span className="title-name" data-tauri-drag-region>{active ? active.name : 'PostgreSQL workspace'}</span>{active?.id === DEMO_ID && <span className="demo-label">DEMO</span>}</div>
      <div className="title-actions"><button className="icon-button" title="Toggle sidebar" aria-label="Toggle sidebar" onClick={() => setSidebar(!sidebar)}><LayoutPanelLeft size={16} /></button><button className="icon-button" title={`Appearance: ${appearance}. Click to cycle.`} aria-label={`Appearance: ${appearance}`} onClick={switchTheme}>{appearance === 'dark' ? <Moon size={16} /> : appearance === 'light' ? <Sun size={16} /> : <Monitor size={16} />}</button><button className="icon-button" title="Help and shortcuts" aria-label="Help and shortcuts" onClick={() => setHelp(true)}><CircleHelp size={16} /></button></div>
    </header>
    <div className="workspace">
      {sidebar && <aside className="sidebar">
        <div className="sidebar-heading"><span>Connections</span>
          <button className="icon-button" aria-label="New connection" title="New connection" disabled={locked} onClick={() => guard(() => setConnectionDialog({}))}><Plus size={18} /></button>
        </div>
        <div className="sidebar-search"><Search size={15} />
          <input ref={search} type="text" autoCorrect="off" autoCapitalize="none" spellCheck={false} aria-label="Filter tables" placeholder="Find a table" value={filter} onChange={e => setFilter(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setFilter(''); }} />
          {filter ? <button aria-label="Clear search" onClick={() => { setFilter(''); search.current?.focus(); }}><X size={14} /></button> : <kbd>⌘ K</kbd>}
        </div>
        <nav className="database-tree" aria-label="Databases">
          {connections.map(profile => {
            const loaded = tableCache[profile.id];
            const open = expanded.has(profile.id) || !!needle;
            const matches = loaded?.filter(t => `${t.schema}.${t.name}`.toLowerCase().includes(needle)) ?? [];
            const schemas = [...new Set(matches.map(table => table.schema))];
            return <div key={profile.id}>
              <div className={`database-row ${active?.id === profile.id ? 'active' : ''}`}>
                <button className="icon-button" aria-label={`${open ? 'Collapse' : 'Expand'} ${profile.name}`} aria-expanded={open} disabled={!!needle} onClick={() => setExpanded(current => { const next = new Set(current); open ? next.delete(profile.id) : next.add(profile.id); return next; })}>{open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}</button>
                <button className="database-name" disabled={locked} onClick={() => connectSaved(profile)} title={`${profile.database} · ${profile.host}`}><Database size={14} /><span>{profile.name}</span></button>
                <button className="icon-button" disabled={locked} aria-label={`Refresh ${profile.name}`} title="Connect and refresh tables" onClick={() => connectSaved(profile)}><RefreshCw size={12} /></button>
                {profile.id !== DEMO_ID && <button className="icon-button" disabled={locked} aria-label={`Connection settings for ${profile.name}`} title="Connection settings" onClick={() => setConnectionDialog({ existing: profile })}><Settings2 size={12} /></button>}
              </div>
              {open && <div className="database-schemas">{schemas.map(schema => {
                const key = `${profile.id}:${schema}`;
                const shown = !!needle || !collapsed.has(key);
                const items = matches.filter(t => t.schema === schema);
                return <div key={schema}>
                  <button className="schema-heading" aria-expanded={shown} disabled={!!needle} onClick={() => setCollapsed(current => {
                    const next = new Set(current); next.has(key) ? next.delete(key) : next.add(key); return next;
                  })}>{shown ? <ChevronDown size={13} /> : <ChevronRight size={13} />}<span>{schema}</span><small>{items.length}</small></button>
                  {shown && items.map(table => <button className={`table-item ${active?.id === profile.id && selectedTable?.oid === table.oid ? 'active' : ''}`}
                    key={table.oid} disabled={locked} onClick={() => browse(table, profile)} title={`Open ${table.schema}.${table.name} in a table tab`}>
                    <Table2 size={14} /><span>{table.name}</span>{['v', 'm'].includes(table.kind) && <small>view</small>}
                  </button>)}
                </div>;
              })}
              {!loaded && <p className="database-hint">{refreshing && profile.id === active?.id ? 'Loading tables…' : 'Click the connection to load tables.'}</p>}
              {loaded && !matches.length && <p className="database-hint">{needle ? <><SearchX size={14} /> No matching tables</> : 'No user tables found.'}</p>}
              </div>}
            </div>;
          })}
          {!connections.length && <div className="sidebar-empty"><Database size={20} /><strong>No connections yet</strong><span>Connect a database or try the demo to browse tables here.</span></div>}
        </nav>
        <div className="sidebar-bottom"><span className="pg-logo"><Database size={13} /></span><span>PostgreSQL</span><span className="version">v{appVersion}</span></div>
      </aside>}
      <main className="main">
        {!active || !currentTab ? <div className="welcome">
          <div className="welcome-mark"><Database size={32} strokeWidth={1.7} /></div>
          <h1>{profiles.length ? 'Open a connection' : 'Connect to PostgreSQL'}</h1>
          <p>{profiles.length ? 'Pick a saved database or add a new connection.' : 'New connections start in read-only mode. Browse tables and run queries with protection against accidental writes.'}</p>
          {profiles.length > 0 && <div className="saved-connections">{profiles.map(p => <button key={p.id} disabled={locked} onClick={() => connectSaved(p)}>
            <Database size={18} /><span><strong>{p.name}</strong><small>{p.database} · {p.host}</small></span>
            {p.readOnly ? <LockKeyhole size={15} aria-label="Read-only" /> : <LockOpen className={p.directWrites ? 'direct-icon' : 'write-icon'} size={15} aria-label={accessMode(p)} />}<ChevronRight size={14} />
          </button>)}</div>}
          <div className="welcome-actions">
            <button className="primary-button" disabled={locked} onClick={() => setConnectionDialog({})}><Plus size={16} />New connection</button>
            <button className="secondary-button" disabled={locked} onClick={() => void enterDemo()}>Explore the demo<ArrowRight size={15} /></button>
          </div>
          <div className="welcome-footnote"><ShieldCheck size={15} />The demo uses sample data on this device.</div>
        </div> : <>
          <TabBar tabs={tabs} activeId={tabId} pendingEdits={!!edits.length} locked={locked}
            connectionName={id => profileFor(id)!.name} onNew={newTab} onClose={requestClose}
            onSelect={tab => guard(() => openTab(tab, profileFor(tab.profileId)!))} />
          <div className="query-toolbar">
            <div className="query-context" title={demo ? 'Sample data only' : target}>
              <Database size={14} /><strong>{active.database}</strong>{!demo && <span className="host-label">{active.host}</span>}
              {demo ? <span className="access-badge demo">Sample data</span> :
                <button className={`access-badge ${modeInfo[accessMode(active)].style}`} disabled={locked} title="Change access mode in connection settings"
                  onClick={() => setConnectionDialog({ existing: active })}>
                  {active.readOnly ? <LockKeyhole size={12} /> : <LockOpen size={12} />}{accessMode(active)}<Settings2 size={12} />
                </button>}
            </div>
            <div className="query-actions">
              {busy ? <button className="stop-button" disabled={applying || demo} onClick={() => { if (operation) void api.cancel(active.id, operation).catch(err => setError(message(err))); }}><Square size={12} fill="currentColor" />Cancel</button> : <>
                <button className="run-all" title="Run the entire editor (⌘ ⇧ Enter)" disabled={cannotRun} onClick={() => void requestRun(true)}>Run all<kbd>⇧⌘↵</kbd></button>
                <button className="run-button" disabled={cannotRun} title={selectedSql ? 'Run only selected SQL' : 'Run the statement at the cursor'} onClick={() => void requestRun()}>
                  {planning ? <LoaderCircle size={13} className="spin" /> : <Play size={12} fill="currentColor" />}{selectedSql ? 'Run selection' : 'Run statement'}<kbd>⌘↵</kbd>
                </button>
              </>}
            </div>
          </div>
          <section className="editor-pane" style={{ height: editorHeight }} aria-label="Query editor">
            <SqlEditor ref={editor} tabId={tabId} value={currentTab.sql} tables={tables} onSelection={setSelectedSql}
              onChange={sql => setTabs(current => current.map(t => t.id === tabId ? { ...t, sql } : t))} onRun={all => void requestRun(all)} />
          </section>
          <div className="pane-divider" role="separator" aria-label="Resize SQL editor" aria-orientation="horizontal" tabIndex={0} onKeyDown={e => { if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); setEditorHeight(h => Math.max(110, Math.min(window.innerHeight - 340, h + (e.key === 'ArrowUp' ? -20 : 20)))); } }} onPointerDown={e => { e.currentTarget.setPointerCapture(e.pointerId); }} onPointerMove={e => { if (e.currentTarget.hasPointerCapture(e.pointerId)) setEditorHeight(h => Math.max(110, Math.min(window.innerHeight - 340, h + e.movementY))); }} onPointerUp={e => e.currentTarget.releasePointerCapture(e.pointerId)}><span /></div>
          <section className="results-pane" aria-label="Results workspace"><div className="results-toolbar"><div className="result-tabs"><button className={view === 'results' ? 'active' : ''} onClick={() => setView('results')}><Table2 size={14} />Results{result && <span className="count">{result.rows.length.toLocaleString()}</span>}</button>{details && <button className={view === 'structure' ? 'active' : ''} onClick={() => { setFinding(false); setCell(null); setView('structure'); }}>Structure</button>}</div><div className="result-actions">
                {view === 'results' && !!result?.rows.length && <button className="icon-button" disabled={locked} aria-label="Filter results" title="Filter loaded rows (⌘ F)" aria-pressed={finding} onClick={() => { setCell(null); setFinding(!finding); }}><Search size={15} /></button>}
                {cell && result && <button className="icon-button" disabled={locked} title="Copy cell (⌘ C)" aria-label="Copy cell" onClick={() => void copyCell(cell.row, cell.column)}><Copy size={14} /></button>}
                {cell && result?.columns[cell.column]?.editable && <button className="text-button" disabled={locked} onClick={() => stage({ ...cell, value: null })}>Set NULL</button>}<button className="icon-button" aria-label="Refresh results" title="Refresh results" disabled={!result || !lastSql.current || locked || edits.length > 0} onClick={() => void run(lastSql.current)}><RefreshCw size={14} /></button><div className="export-controls" ref={exportControls}>
                <button className="text-button" disabled={!result?.columns.length || busy || applying} aria-expanded={exportMenu} onClick={() => { setExportMenu(!exportMenu); setExportSettings(false); }}><ArrowDownToLine size={14} />Export<ChevronDown size={12} /></button>
                <button className="text-button export-settings-button" aria-label="Export settings" aria-expanded={exportSettings} onClick={() => { setExportSettings(!exportSettings); setExportMenu(false); }}><Settings2 size={13} />{exportFormat.toUpperCase()}</button>
                {exportMenu && <div className="export-popover"><button onClick={() => void exportResults('file')}>{finding ? 'Save all loaded rows' : 'Save file'}</button><button onClick={() => void exportResults('clipboard')}>{finding ? 'Copy all loaded rows' : 'Copy to clipboard'}</button></div>}
                {exportSettings && <div className="export-popover"><label>Data format<select value={exportFormat} onChange={e => setExportFormat(e.target.value as ExportFormat)}><option value="csv">CSV</option><option value="json">JSON</option><option value="tsv">TSV</option></select></label></div>}
              </div></div></div>
          {error && <div className="notice error" role="alert"><span>{error}</span><button className="icon-button" onClick={() => setError('')} aria-label="Dismiss error"><X size={14} /></button></div>}
          {notice && <div className="notice success" role="status"><CheckCheck size={15} /><span>{notice}</span><button className="icon-button" onClick={() => setNotice('')} aria-label="Dismiss notification"><X size={14} /></button></div>}
          {execution && (execution.totalStatements > 1 || serverMessages > 0) && <details className="execution-summary" open={serverMessages > 0}><summary>{execution.statements.filter(s => s.committed).length} / {execution.totalStatements} statements committed · {serverMessages > 0 && <>{serverMessages} server {serverMessages === 1 ? 'message' : 'messages'} · </>}Execution details</summary><ol>{execution.statements.map(statement => <li key={statement.number}><strong>{statement.number}. {statement.command}</strong><span>{statement.committed ? 'Committed' : 'Not committed'} · {statement.returnedRows ? `${statement.returnedRows} rows returned` : `${statement.affectedRows} rows affected`} · {statement.elapsedMs} ms</span>{statement.messages.length > 0 && <ul className="server-messages" aria-label={`Server messages for statement ${statement.number}`}>{statement.messages.map((item, index) => <li key={index} className={`server-message${item.severity === 'WARNING' ? ' warning' : ''}`}><em>{item.severity}</em><span>{item.message}{item.detail && <small>Detail: {item.detail}</small>}{item.hint && <small>Hint: {item.hint}</small>}</span></li>)}</ul>}</li>)}</ol></details>}
          {result?.truncated && <div className="notice warning">Showing up to 1,000 rows / 8 MiB. Remaining results were canceled. Use LIMIT and filters to narrow your query.</div>}
          {edits.length > 0 && <div className="pending-bar"><span><i className="pending-dot" /><strong>{edits.length} pending {edits.length === 1 ? 'change' : 'changes'}</strong><small>across {pendingRows} {pendingRows === 1 ? 'row' : 'rows'}</small></span><div><button className="text-button" disabled={applying} onClick={() => setDiscard(() => () => { setEdits([]); setNotice('Pending changes discarded.'); })}><Undo2 size={14} />Discard</button><button className="apply-button" disabled={locked} onClick={() => void saveEdits()}>{direct ? <><CheckCheck size={14} />{applying ? 'Applying…' : 'Apply changes'}</> : <><ShieldCheck size={14} />Review changes</>}<kbd>⌘ S</kbd></button></div></div>}
          {view === 'structure' && details ? <div className="structure-view"><table><thead><tr><th>Column</th><th>Type</th><th>Nullable</th><th>Default</th></tr></thead><tbody>{details.columns.map(column => <tr key={column.name}><td>{column.primaryKey && <KeyRound size={12} className="key-icon" />}{column.name}</td><td><code>{column.dataType}</code></td><td>{column.nullable ? 'Yes' : 'No'}</td><td><code>{column.defaultValue ?? '—'}</code></td></tr>)}</tbody></table><h3>Indexes</h3>{details.indexes.map(index => <div className="index-definition" key={index.name}><strong>{index.name}</strong><code>{index.definition}</code></div>)}</div> : result?.columns.length ? <ResultGrid key={result.id} result={result} edits={edits} onEdit={stage} onSelect={setCell} onCopy={copyCell} finding={finding} onCloseSearch={() => setFinding(false)} disabled={locked} /> : <div className="result-empty">{busy ? <LoaderCircle size={23} className="spin" /> : <Table2 size={25} strokeWidth={1.4} />}<strong>{busy ? 'Running your query…' : result ? 'Statement complete' : 'No query results yet'}</strong><p>{busy ? 'You can cancel a running query at any time.' : result ? `${result.affectedRows} ${result.affectedRows === 1 ? 'row' : 'rows'} affected.` : 'Run a query or choose a table in the sidebar.'}</p>{!busy && !result && <span className="shortcut"><kbd>⌘</kbd><kbd>↵</kbd> to run SQL</span>}</div>}
          {result && <div className="result-footer"><span>{result.readOnlyReason ? <><LockKeyhole size={11} />{result.readOnlyReason}</> : <><span className="editable-dot" />Double-click a cell to edit · Enter to stage · Esc to cancel</>}</span><span>{demo ? '' : `${result.elapsedMs.toLocaleString()} ms`}</span></div>}</section>
        </>}
      </main>
    </div>
    <footer className="statusbar"><span className="connection-status"><i className={`status-dot ${!active || (active.id !== DEMO_ID && !connected.has(active.id)) ? 'offline' : ''}`} />{active ? demo ? 'Demo workspace · No database connected' : connected.has(active.id) ? 'Connected' : 'Connects on demand' : 'No active connection'}
      {active && !demo && <span className="status-target" title={target}>{target}</span>}
    </span><span>{active && !demo && connected.has(active.id) && <>{tlsStatus[active.tls]}<i className="status-divider" /></>}UTF-8</span></footer>
    {connectionDialog && <ConnectionDialog existing={connectionDialog.existing}
      pendingEdits={edits.length > 0}
      hasUnsavedChanges={tabs.some(tab => tab.profileId === connectionDialog.existing?.id && hasDraft(tab))
        || (active?.id === connectionDialog.existing?.id && edits.length > 0)}
      onClose={() => setConnectionDialog(null)} onConnect={connect} onDelete={deleteConnection} />}
    {quit && <Dialog title="Close the workspace?" onClose={() => setQuit(null)}>
      <p className="dialog-copy">You have {drafts} edited SQL {drafts === 1 ? 'draft' : 'drafts'} and {edits.length} pending cell {edits.length === 1 ? 'change' : 'changes'}. Closing the window discards this work.</p>
      <div className="dialog-footer">
        <button className="secondary-button" onClick={() => setQuit(null)}>Keep working</button>
        <button className="danger-button" onClick={quit}>Discard and close</button>
      </div>
    </Dialog>}
    {closing && <Dialog title={closing.tabs.length === 1 ? `Close ${closing.tabs[0].name}?` : `Close ${closing.tabs.length} tabs?`} onClose={() => setClosing(null)}>
      <p className="dialog-copy">Closing {closing.tabs.length === 1 ? 'this tab' : 'these tabs'} will discard {[
        closing.drafts && `${closing.drafts} SQL ${closing.drafts === 1 ? 'draft' : 'drafts'}`,
        closing.edits && `${closing.edits} pending cell ${closing.edits === 1 ? 'edit' : 'edits'}`,
      ].filter(Boolean).join(' and ')}.</p>
      <div className="dialog-footer">
        <button className="secondary-button" onClick={() => setClosing(null)}>Keep editing</button>
        <button className="danger-button" onClick={() => closeTabs(closing.tabs)}>Discard and close</button>
      </div>
    </Dialog>}
    {plan && active && <Dialog title={blocked ? 'Read-only connection' : plan.writes ? 'Review SQL before running' : 'Run multiple statements?'} wide onClose={() => setPlan(null)}>
      <div className="sql-review">
        <div className="review-target"><Database size={16} /><strong>{active.name}</strong><code>{target}</code></div>
        {blocked ? <p><LockKeyhole size={15} />This SQL may change data. Nothing ran. To allow changes, review the read-only setting for this connection.</p> :
          <p>{plan.count} {plan.count === 1 ? 'statement' : 'statements'} will run on <strong>{active.database}</strong>. {plan.writes ? 'This SQL can change data.' : 'PostgreSQL will run this in read-only mode.'} {plan.count > 1 && 'If a statement fails, earlier commits remain.'}</p>}
        {plan.warning && <div className="risk-note"><AlertTriangle size={17} />{plan.warning}</div>}
        <pre tabIndex={0}>{plan.sql}</pre>
        {!blocked && plan.warning && <label>Type <strong>{active.database}</strong> to confirm the target database
          <input autoComplete="off" autoCorrect="off" spellCheck={false} autoCapitalize="none" value={confirmedName} onChange={e => setConfirmedName(e.target.value)} />
        </label>}
      </div>
      <div className="dialog-footer">
        <button className="secondary-button" onClick={() => setPlan(null)}>Back to editor</button>
        {!blocked && <button type="button" className={plan.writes ? 'danger-button' : 'primary-button'} disabled={!!plan.warning && confirmedName !== active.database}
          onClick={() => { setPlan(null); void run(plan.sql, active, false, undefined, plan.writes); }}>
          {plan.writes ? <ShieldAlert size={15} /> : <Play size={13} />}{plan.writes ? 'Run with write access' : 'Run statements'}
        </button>}
      </div>
    </Dialog>}
    {discard && <Dialog title="Discard pending changes?" onClose={() => setDiscard(null)}><p className="dialog-copy">You have {edits.length} unapplied cell {edits.length === 1 ? 'edit' : 'edits'}. Discarding restores the loaded values.</p><div className="dialog-footer"><button className="secondary-button" onClick={() => setDiscard(null)}>Keep editing</button><button className="danger-button" onClick={() => { const next = discard; setEdits([]); setDiscard(null); next(); }}>Discard changes</button></div></Dialog>}
    {review && <Dialog title="Review your changes" wide busy={applying} onClose={() => setReview(null)}><div className="review-summary"><span className="review-icon"><CheckCheck size={22} /></span><div><strong>{review.length} {review.length === 1 ? 'row' : 'rows'} will be updated</strong><p>{active?.id === DEMO_ID ? 'Demo only. Changes affect the sample data in this session.' : 'All updates apply together. Conflicts or errors roll back the entire batch.'}</p></div></div>{!demo && <div className="review-target edit-target"><Database size={15} /><code>{target}</code></div>}
    <div className="review-list">{review.map((update, index) => <section className="update-preview" key={update.row}><div className="update-title">UPDATE {index + 1}<span>Result row {update.row + 1}</span></div><div className="value-changes">{edits.filter(edit => edit.row === update.row).map(edit =>
      <div key={edit.column}><strong>{result?.columns[edit.column].name}</strong>
        <code>{result?.rows[edit.row][edit.column] === null ? 'NULL' : JSON.stringify(result?.rows[edit.row][edit.column])}</code>
        <ArrowRight size={14} /><code>{edit.value === null ? 'NULL' : JSON.stringify(edit.value)}</code>
      </div>)}</div>
    <details className="sql-details"><summary>SQL and parameters</summary><pre>{update.sql}</pre><div className="parameter-list">{update.parameters.map((value, i) => <div key={i}><code>${i + 1}</code><span className={value === null ? 'null-value' : ''}>{value === null ? 'NULL' : JSON.stringify(value)}</span></div>)}</div></details></section>)}</div>{reviewError && <div className="form-error" role="alert">{reviewError}</div>}<div className="dialog-footer"><button className="secondary-button" disabled={applying} onClick={() => setReview(null)}>Back to editing</button><button className="primary-button" disabled={applying} onClick={() => void apply()}>{applying ? <LoaderCircle size={14} className="spin" /> : <Play size={13} fill="currentColor" />}{applying ? 'Applying…' : `Apply ${review.length} ${review.length === 1 ? 'update' : 'updates'}`}</button></div></Dialog>}
    {help && <Dialog title="Shortcuts and safety" onClose={() => setHelp(false)}>
      <div className="help-list">
        <p><kbd>⌘ Enter</kbd><span>Run the selection or current statement</span></p>
        <p><kbd>⇧ ⌘ Enter</kbd><span>Run the whole editor</span></p>
        <p><kbd>⌘ K</kbd><span>Find a table</span></p>
        <p><kbd>Ctrl Space</kbd><span>Suggest tables and columns</span></p>
        <p><kbd>⌘ F in results</kbd><span>Filter the loaded rows</span></p>
        <p><kbd>⌘ C</kbd><span>Copy a selected cell</span></p>
        <p><kbd>Double-click / Enter</kbd><span>Edit a cell, then press Enter to stage</span></p>
        <p><kbd>⌘ S</kbd><span>{direct ? 'Apply pending changes immediately' : 'Review pending changes'}</span></p>
        <p><kbd>Right-click a tab</kbd><span>Close this tab, others, tabs on either side or all tabs</span></p>
        <p><kbd>Esc</kbd><span>Cancel an edit or close a dialog</span></p><hr />
        <p>New connections start read-only. Click the access badge next to the database name to change modes. In Direct writes mode, SQL and staged edits need no confirmation.</p>
        <p>Statements outside explicit transactions commit separately. Stopping a script keeps earlier commits. The last result is shown, limited to 1,000 rows or 8 MiB.</p>
        <p>To edit a table, include its full primary key. Exports include loaded rows without pending edits. SQL drafts and results stay in memory until you close the app.</p>
        <p>v{appVersion} · PostgreSQL</p>
      </div>
    </Dialog>}
    {!active && error && <div className="global-error" role="alert">{error}<button className="icon-button" aria-label="Dismiss error" onClick={() => setError('')}><X size={14} /></button></div>}
  </div>;
}
