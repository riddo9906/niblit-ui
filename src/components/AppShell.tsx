import { type ReactNode, useEffect, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { cn } from '../lib/utils';
import { useRuntimeStore } from '../state/runtimeStore';
import { useLiveDesktop } from '../state/liveDesktopStore';
import type { LayerName } from '../types/runtime';
import { StatusDot, statusKind } from './ui/StatusDot';
import CommandPalette from './commands/CommandPalette';
import BootScreen, { useBootGate } from './BootScreen';
import SystemInspector from './SystemInspector';
import { savePreferences, usePreferences } from '../lib/preferences';
import AmbientBackdrop from './AmbientBackdrop';

/** Small inline monochrome markers (currentColor tinted). No external icon dep. */
function NavIcon({ icon }: { icon: string }) {
  const paths: Record<string, string> = {
    desktop: 'M2 3h12v7H2zM6 12.5h4',
    overview: 'M3 3h4v4H3zM10 3h3v3h-3zM3 10h4v4H3zM10 10h5v4h-5z',
    chat: 'M3 2h10v9H5l-2 2V2z',
    search: 'M7 3a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM10 10l3.5 3.5',
    brain: 'M8 2a3 3 0 0 1 3 3v3a3 3 0 0 1-6 0V5a3 3 0 0 1 3-3z',
    wave: 'M2 11l2-2 2 2 3-3 3 3v3H2z',
    memory: 'M3 4h10v2H3zM5 7h8v5a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V7z',
    folder: 'M3 4h10v1H3zm2 3l1-2h4l1 2h2v7a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7z',
    exec: 'M5 3l6 5-6 5z',
    trade: 'M3 9l3-3 2 2 3-3 3 3h2v3H3z',
    cmd: 'M5 5l6 6M11 5l-6 6',
    activity: 'M2 8h2l1.5-4 2.5 8 1.5-4h3',
    capabilities: 'M2 3h5v5H2zM9 3h5v5H9zM2 10h5v3H2zM9 10h5v3H9z',
  };
  return (
    <svg viewBox="0 0 16 16" className="navicon" aria-hidden="true">
      <path d={paths[icon] ?? paths.overview} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

interface NavItem { to: string; label: string; sub: string; icon: string; end?: boolean; }

const navGroups: Array<{ id: string; label: string; items: NavItem[] }> = [
  {
    id: 'intelligence',
    label: 'Intelligence',
    items: [
      { to: '/chat', label: 'Chat', sub: 'Ask and act', icon: 'chat' },
      { to: '/search', label: 'Search', sub: 'Discover sources', icon: 'search' },
      { to: '/browser', label: 'Browser', sub: 'Rendered web', icon: 'folder' },
      { to: '/intel', label: 'Research', sub: 'Evidence & memory', icon: 'brain' },
      { to: '/harnesses', label: 'Harnesses', sub: 'Pick the active harness', icon: 'capabilities' },
      { to: '/playbook', label: 'Playbook', sub: 'Agents & sign-in', icon: 'brain' },
      { to: '/collab-room', label: 'Collab room', sub: 'Agent group chat', icon: 'chat' },
    ],
  },
  {
    id: 'operations',
    label: 'Operations',
    items: [
      { to: '/market', label: 'Market desk', sub: 'Trading & market cognition', icon: 'trade' },
      { to: '/commands', label: 'Command', sub: 'All capabilities', icon: 'cmd' },
      { to: '/desktop', label: 'Desktop Commander', sub: 'Governed desktop', icon: 'desktop' },
      { to: '/live', label: 'Live Remote View', sub: 'Stream & control', icon: 'desktop' },
      { to: '/consoles', label: 'Standalone consoles', sub: 'Four operator windows', icon: 'capabilities' },
      { to: '/files', label: 'Files', sub: 'Niblit workspace', icon: 'folder' },
    ],
  },
  {
    id: 'system',
    label: 'System',
    items: [
      { to: '/status', label: 'Stack status', sub: 'Running, failed, approvals, chat', icon: 'overview' },
      { to: '/overview', label: 'System overview', sub: 'Runtime home', icon: 'overview' },
      { to: '/desk', label: 'Control desk', sub: 'Readiness & approvals', icon: 'capabilities' },
      { to: '/approvals', label: 'Approvals', sub: 'Shopify, MCP, training, live', icon: 'capabilities' },
      { to: '/models', label: 'Models', sub: 'Inventory & roles', icon: 'wave' },
      { to: '/capabilities', label: 'Capabilities', sub: 'MCP, tools & skills', icon: 'capabilities' },
      { to: '/capabilities?tab=skills', label: 'Skills', sub: 'Instructions & versions', icon: 'capabilities' },
      { to: '/activity', label: 'Activity', sub: 'Traces & spans', icon: 'activity' },
      { to: '/architecture', label: 'Architecture', sub: 'Repositories & layers', icon: 'brain' },
      { to: '/spatial', label: 'Spatial plan', sub: 'Measured floor plan', icon: 'overview' },
      { to: '/settings', label: 'Settings', sub: 'Connection & preferences', icon: 'cmd' },
    ],
  },
];

const layers: Array<{ key: LayerName; label: string }> = [
  { key: 'cognitive', label: 'Core' },
  { key: 'inference', label: 'Cloud' },
  { key: 'execution', label: 'Execution' },
];

type SimpleEvent = { id: string; type: string; timestamp: number };

function HeaderBar({ layerStatus, onOpenBoot, developerMode, onToggleDeveloperMode }: { layerStatus: Record<LayerName, string>; onOpenBoot: () => void; developerMode: boolean; onToggleDeveloperMode: () => void }) {
  const ok = statusKind(layerStatus.cognitive) === 'ok';
  return (
    <header className="header-bar">
      <div className="header-bar__left">
        <NavLink to="/" className="niblit-logo" title="Niblit desktop launcher">
          <span className="niblit-logo__dot" />
          <span className="niblit-logo__text">NIBLIT</span>
        </NavLink>
        <span className="niblit-tagline">Unified Intelligence Operating Environment</span>
      </div>
      <div className="header-bar__right">
        <button type="button" className="header-pill" onClick={onOpenBoot} title="Open the boot log">
          Boot log
        </button>
        <NavLink to="/" className="header-pill">Workspaces</NavLink>
        <button type="button" className="header-pill" aria-pressed={developerMode} onClick={onToggleDeveloperMode} title="Switch between guided and engineering workspaces">
          Developer Mode {developerMode ? 'On' : 'Off'}
        </button>
        <StatusDot status={layerStatus.cognitive} label={ok ? 'CORE CONNECTED' : undefined} pulse={ok} />
        <span className="header-meta">v0.1.0 · R27</span>
      </div>
    </header>
  );
}

function NavSection({ group }: { group: { id: string; label: string; items: NavItem[] } }) {
  return (
    <div className="nav-section">
      <div className="nav-section__label">{group.label}</div>
      {group.items.map((item) => (
        <NavLink
          key={item.to}
          to={item.to}
          end={item.end ?? false}
          className={({ isActive }) => cn('nav-item', isActive ? 'nav-item--active' : 'nav-item--inactive')}
        >
          <span className="nav-item__icon"><NavIcon icon={item.icon} /></span>
          <span className="nav-item__body">
            <span className="nav-item__label">{item.label}</span>
            <span className="nav-item__sub">{item.sub}</span>
          </span>
          <span className="nav-item__rail" />
        </NavLink>
      ))}
    </div>
  );
}

function LeftSidebar({ developerMode }: { developerMode: boolean }) {
  return (
    <aside className="side-nav">
      <NavLink to="/" end className={({ isActive }) => cn('launcher-link', isActive && 'launcher-link--active')}>
        <span className="launcher-link__glyph" aria-hidden="true">▦</span>
        <span>
          <strong>NIBLIT DESKTOP</strong>
          <small>All workspaces</small>
        </span>
      </NavLink>
      <nav className="nav">
        {navGroups.map((group) => (
          <NavSection key={group.id} group={group} />
        ))}
        {developerMode && (
          <div className="nav-section">
            <div className="nav-section__label">Developer</div>
            <NavLink to="/developer" className={({ isActive }) => cn('nav-item', isActive ? 'nav-item--active' : 'nav-item--inactive')}>
              <span className="nav-item__icon"><NavIcon icon="activity" /></span>
              <span className="nav-item__body">
                <span className="nav-item__label">Execution plane</span>
                <span className="nav-item__sub">Runtime · MCP · tasks</span>
              </span>
              <span className="nav-item__rail" />
            </NavLink>
          </div>
        )}
      </nav>
      <div className="nav__footer">
        <span className="nav-footprint">Local runtime · Offline-first</span>
      </div>
    </aside>
  );
}

function StatusBar({
  layerStatus,
  activeLayer,
  onToggleContext,
  contextOpen,
}: {
  layerStatus: Record<LayerName, string>;
  activeLayer: LayerName;
  onToggleContext: () => void;
  contextOpen: boolean;
}) {
  const { live, showPanel, setShowPanel } = useLiveDesktop();
  return (
    <footer className="status-bar">
      <div className="status-bar__layers">
        {layers.map((layer) => (
          <span key={layer.key} className="status-bar__item">
            <StatusDot status={layerStatus[layer.key]} />
            <span className="status-bar__label">{layer.label}</span>
            <span className={cn('status-bar__value', activeLayer === layer.key && 'status-bar__value--active')}>
              {layerStatus[layer.key]}
            </span>
          </span>
        ))}
      </div>
      <div className="status-bar__right">
        <NavLink to="/" className="observe-badge">LAUNCHER</NavLink>
        <NavLink to="/live" className="observe-badge">LIVE VIEW</NavLink>
        <button
          type="button"
          className="context-toggle"
          onClick={() => setShowPanel((v) => !v)}
          aria-pressed={live || showPanel}
          title="Show or hide the Live Remote Desktop panel across views"
        >
          {live || showPanel ? 'Hide Live Panel' : 'Live Panel'}
        </button>
        <NavLink to="/search" className="observe-badge">SEARCH</NavLink>
        <NavLink to="/browser" className="observe-badge">BROWSER WORKSPACE</NavLink>
        <button
          type="button"
          className="context-toggle"
          onClick={onToggleContext}
          aria-label={contextOpen ? 'Hide system inspector' : 'Show system inspector'}
        >
          {contextOpen ? '✕ Inspector' : 'Inspector'}
        </button>
        <span className="status-bar__version">Niblit v0.1.0</span>
      </div>
    </footer>
  );
}

/** The MCS window is a dedicated desk, not an app launch: it opens straight
 * onto the desk instead of the launch overlay. */
function inMcsWindow(): boolean {
  return typeof window !== 'undefined' && (window as Window & { __NIBLIT_MCS__?: string }).__NIBLIT_MCS__ === '1';
}

export default function AppShell({ children }: { children: ReactNode }) {
  const preferences = usePreferences();
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = preferences.theme;
    root.dataset.density = preferences.density;
    root.dataset.reducedMotion = String(preferences.reduceMotion);
    root.style.zoom = String(preferences.textScale / 100);
    // Interface transparency over the live ambient mark. 0 = solid panels,
    // 90 = mostly see-through. The mark gets stronger as the interface clears.
    const transparency = Math.max(0, Math.min(90, preferences.uiTransparency)) / 100;
    root.style.setProperty('--ui-transparency', String(transparency));
    root.style.setProperty('--ui-opacity', String(1 - transparency));
    root.style.setProperty('--ambient-strength', String(0.25 + transparency * 0.55));
    root.dataset.ambient = preferences.ambientBackground ? 'on' : 'off';
  }, [preferences.theme, preferences.density, preferences.reduceMotion,
      preferences.textScale, preferences.uiTransparency, preferences.ambientBackground]);
  const [contextOpen, setContextOpen] = useState(true);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const boot = useBootGate();
  const { layerStatus, activeLayer, events } = useRuntimeStore();
  const systemOk = statusKind(layerStatus.cognitive) === 'ok';

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setPaletteOpen((open) => !open);
      }
      if (event.key === 'Escape') setPaletteOpen(false);
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="app-shell">
      <AmbientBackdrop />
      <HeaderBar
        layerStatus={layerStatus}
        onOpenBoot={boot.open}
        developerMode={preferences.developerMode}
        onToggleDeveloperMode={() => savePreferences({ ...preferences, developerMode: !preferences.developerMode })}
      />
      <div className="shell-body">
        <LeftSidebar developerMode={preferences.developerMode} />
        <main className="workspace">
          <div className="workspace__surface">
            {!systemOk && (
              <div className="shell-banner shell-banner--info">
                <StatusDot status={layerStatus.cognitive} />
                <span>Core is {layerStatus.cognitive.toLowerCase()}. Workspace available in read-only mode.</span>
              </div>
            )}
            {children}
          </div>
        </main>
        {contextOpen && (
          <aside className="context-panel context-panel--inspector" aria-label="Niblit System Inspector">
            <div className="context-panel__head">
              <h2>System Inspector</h2>
              <span>{events.length} runtime events</span>
            </div>
            <SystemInspector />
          </aside>
        )}
      </div>
      <StatusBar
        layerStatus={layerStatus}
        activeLayer={activeLayer}
        onToggleContext={() => setContextOpen((o) => !o)}
        contextOpen={contextOpen}
      />
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
      {boot.visible && !inMcsWindow() && <BootScreen onDone={boot.close} />}
    </div>
  );
}

export type { SimpleEvent };
