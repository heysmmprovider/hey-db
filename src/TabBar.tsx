import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { FileCode2, Plus, Table2, X } from 'lucide-react';
import { hasDraft, tabCloseOptions, type Tab } from './workspace';

type TabBarProps = {
  tabs: Tab[];
  activeId: string;
  pendingEdits: boolean;
  locked: boolean;
  connectionName: (id: string) => string;
  onSelect: (tab: Tab) => void;
  onClose: (tabs: Tab[]) => void;
  onNew: () => void;
};

type MenuTarget = { tab: Tab; trigger: HTMLElement; x: number; y: number };

export default function TabBar({ tabs, activeId, pendingEdits, locked, connectionName, onSelect, onClose, onNew }: TabBarProps) {
  const strip = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [target, setTarget] = useState<MenuTarget | null>(null);

  useEffect(() => {
    strip.current?.querySelector('.query-tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeId]);

  useLayoutEffect(() => {
    if (!target) return;
    const element = menu.current;
    if (!element || locked) { setTarget(null); return; }
    element.style.left = Math.max(6, Math.min(target.x, window.innerWidth - element.offsetWidth - 6)) + 'px';
    element.style.top = Math.max(6, Math.min(target.y, window.innerHeight - element.offsetHeight - 6)) + 'px';
    element.querySelector('button')?.focus({ preventScroll: true });

    const dismiss = () => setTarget(null);
    const outside = (e: PointerEvent) => { if (!element.contains(e.target as Node)) dismiss(); };
    document.addEventListener('pointerdown', outside, true);
    window.addEventListener('resize', dismiss);
    window.addEventListener('blur', dismiss);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('resize', dismiss);
      window.removeEventListener('blur', dismiss);
    };
  }, [target, locked]);

  return <div className="tabbar">
    <div className="tabs" ref={strip} onScroll={() => setTarget(null)}>{tabs.map(tab => {
      const active = tab.id === activeId;
      const changed = hasDraft(tab);
      return <div key={tab.id} className={`query-tab ${active ? 'active' : ''} ${target?.tab.id === tab.id ? 'menu-open' : ''}`}
        onContextMenu={e => {
          e.preventDefault();
          if (locked) return;
          const trigger = e.currentTarget.querySelector('button')!;
          const rect = trigger.getBoundingClientRect();
          setTarget({ tab, trigger, x: e.clientX || rect.left, y: e.clientY || rect.bottom });
        }}>
        <button className="tab-target" disabled={locked} aria-pressed={active} aria-haspopup="menu"
          aria-expanded={target?.tab.id === tab.id} title={`${connectionName(tab.profileId)} · ${tab.name}${changed ? ' · Edited draft' : ''}`}
          onClick={() => { if (!active) onSelect(tab); }}
          onKeyDown={e => {
            if (e.key !== 'F10' || !e.shiftKey) return;
            e.preventDefault();
            const rect = e.currentTarget.getBoundingClientRect();
            setTarget({ tab, trigger: e.currentTarget, x: rect.left, y: rect.bottom });
          }}>
          {tab.table ? <Table2 size={14} /> : <FileCode2 size={15} />}<span>{tab.name}</span>
          {(changed || (active && pendingEdits)) && <i className="pending-dot" aria-label="Unsaved changes" />}
        </button>
        <button className="icon-button tab-close" disabled={locked} aria-label={`Close ${tab.name}`} title="Close tab"
          onClick={() => onClose([tab])}><X size={13} /></button>
      </div>;
    })}</div>
    <button className="icon-button new-tab" onClick={onNew} disabled={locked} aria-label="New query" title="New query"><Plus size={17} /></button>
    {target && <div ref={menu} className="tab-menu" role="menu" aria-label={`Tab actions for ${target.tab.name}`}
      onContextMenu={e => e.preventDefault()}
      onKeyDown={e => {
        e.stopPropagation();
        if (e.key === 'Escape' || e.key === 'Tab') {
          setTarget(null);
          target.trigger.focus({ preventScroll: true });
          return;
        }
        const items = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'));
        const index = items.indexOf(e.target as HTMLButtonElement);
        const next = { ArrowDown: index + 1, ArrowUp: index - 1, Home: 0, End: items.length - 1 }[e.key];
        if (next === undefined) return;
        e.preventDefault();
        items[(next + items.length) % items.length].focus();
      }}>
      {tabCloseOptions(tabs, target.tab.id).map(option =>
        <button key={option.label} role="menuitem" tabIndex={-1} disabled={!option.tabs.length}
          onClick={() => { setTarget(null); onClose(option.tabs); }}>{option.label}</button>)}
    </div>}
  </div>;
}
