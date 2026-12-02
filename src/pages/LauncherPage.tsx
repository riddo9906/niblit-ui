import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import WorkspaceIcon from '../components/workspaces/WorkspaceIcon';
import { useLauncherState } from '../lib/launcherState';
import { useRuntimeStore } from '../state/runtimeStore';
import { fetchWorkspaces, type WorkspaceDefinition, type WorkspaceSnapshot } from '../services/workspaceApi';
import { apiUrl } from '../config/api';
import { cn } from '../lib/utils';

/**
 * Niblit Workspace Launcher.
 *
 * The launcher is not a second navigation list: definitions, routes, icons,
 * categories, capabilities and availability all come from Core's authoritative
 * workspace registry. A tile is never shown as available because it rendered;
 * the registry probe reports degraded/unavailable with its observed reason.
 */

const availabilityLabel: Record<WorkspaceDefinition['availability'], string> = {
  available: 'Available',
  degraded: 'Degraded',
  unavailable: 'Unavailable',
};

function Tiles({
  items,
  onOpen,
  onPin,
  pinned,
  registerRef,
  dense = false,
}: {
  items: WorkspaceDefinition[];
  onOpen: (workspace: WorkspaceDefinition) => void;
  onPin: (id: string) => void;
  pinned: string[];
  registerRef?: (element: HTMLButtonElement | null) => void;
  dense?: boolean;
}) {
  return (
    <div className={cn('launcher-grid', dense && 'launcher-grid--dense')}>
      {items.map((workspace) => (
        <article
          key={workspace.id}
          className={cn('launcher-tile', `launcher-tile--${workspace.availability}`)}
          data-workspace-id={workspace.id}
        >
          <button
            type="button"
            ref={registerRef}
            className="launcher-tile__open"
            data-ws-tile
            onClick={() => onOpen(workspace)}
            aria-label={`Open ${workspace.name}. ${workspace.description} Status: ${availabilityLabel[workspace.availability]}. ${workspace.detail}`}
          >
            <span className="launcher-tile__icon"><WorkspaceIcon icon={workspace.icon} size={26} /></span>
            <span className="launcher-tile__body">
              <span className="launcher-tile__name">{workspace.name}</span>
              <span className="launcher-tile__desc">{workspace.description}</span>
              <span className="launcher-tile__caps">
                {workspace.capabilities.slice(0, 3).map((capability) => (
                  <code key={capability}>{capability}</code>
                ))}
              </span>
            </span>
          </button>
          <span className={cn('launcher-tile__status', `launcher-tile__status--${workspace.availability}`)}
                title={workspace.detail}>
            <span className="launcher-tile__dot" aria-hidden="true" />
            {availabilityLabel[workspace.availability]}
          </span>
          <button
            type="button"
            className={cn('launcher-tile__pin', pinned.includes(workspace.id) && 'launcher-tile__pin--on')}
            aria-pressed={pinned.includes(workspace.id)}
            title={pinned.includes(workspace.id) ? 'Unpin workspace' : 'Pin workspace'}
            onClick={() => onPin(workspace.id)}
          >
            {pinned.includes(workspace.id) ? '★' : '☆'}
          </button>
        </article>
      ))}
    </div>
  );
}

export default function LauncherPage() {
  const navigate = useNavigate();
  const { layerStatus } = useRuntimeStore();
  const { pinned, recent, togglePinned, markOpened } = useLauncherState();
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [availabilityFilter, setAvailabilityFilter] = useState<'all' | WorkspaceDefinition['availability']>('all');
  const gridRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async (signal?: AbortSignal, refresh = false) => {
    setLoading(true);
    try {
      const payload = await fetchWorkspaces(signal, refresh);
      if (!signal?.aborted) {
        setSnapshot(payload);
        setError('');
      }
    } catch (cause) {
      if (!signal?.aborted) {
        setError(cause instanceof Error ? cause.message : 'Workspace registry unavailable');
      }
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = window.setInterval(() => void load(controller.signal), 30_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [load]);

  const open = useCallback((workspace: WorkspaceDefinition) => {
    markOpened(workspace.id);
    navigate(workspace.route);
  }, [markOpened, navigate]);

  const filtered = useMemo(() => {
    const term = query.trim().toLowerCase();
    return (snapshot?.workspaces ?? []).filter((workspace) => {
      if (availabilityFilter !== 'all' && workspace.availability !== availabilityFilter) return false;
      if (!term) return true;
      return [workspace.name, workspace.description, workspace.category,
        ...workspace.capabilities].join(' ').toLowerCase().includes(term);
    });
  }, [snapshot, query, availabilityFilter]);

  const categories = useMemo(() => {
    const order: string[] = [];
    for (const workspace of filtered) {
      if (!order.includes(workspace.category)) order.push(workspace.category);
    }
    return order;
  }, [filtered]);

  const byId = useMemo(() => new Map((snapshot?.workspaces ?? []).map((w) => [w.id, w])), [snapshot]);
  const pinnedItems = pinned.map((id) => byId.get(id)).filter((item): item is WorkspaceDefinition => Boolean(item));
  const recentItems = recent.map((id) => byId.get(id)).filter((item): item is WorkspaceDefinition => Boolean(item));

  /** Arrow-key roving across the rendered tiles, independent of grouping. */
  function onKeyDown(event: React.KeyboardEvent<HTMLDivElement>) {
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const tiles = Array.from(gridRef.current?.querySelectorAll<HTMLButtonElement>('[data-ws-tile]') ?? []);
    if (tiles.length === 0) return;
    const index = tiles.indexOf(document.activeElement as HTMLButtonElement);
    if (index === -1) return;
    event.preventDefault();
    const columns = Math.max(1, Math.round(
      (gridRef.current?.clientWidth ?? 900) / Math.max(220, tiles[0].closest('article')?.clientWidth ?? 240),
    ));
    let next = index;
    if (event.key === 'ArrowRight') next = Math.min(index + 1, tiles.length - 1);
    if (event.key === 'ArrowLeft') next = Math.max(index - 1, 0);
    if (event.key === 'ArrowDown') next = Math.min(index + columns, tiles.length - 1);
    if (event.key === 'ArrowUp') next = Math.max(index - columns, 0);
    if (event.key === 'Home') next = 0;
    if (event.key === 'End') next = tiles.length - 1;
    tiles[next]?.focus();
  }

  const counts = snapshot?.counts ?? { available: 0, degraded: 0, unavailable: 0 };
  const coreState = layerStatus.cognitive;

  return (
    <div className="launcher">
      <header className="launcher__header">
        <div>
          <p className="launcher__eyebrow">NIBLIT DESKTOP</p>
          <h1 className="launcher__title">Workspaces</h1>
          <p className="launcher__subtitle">
            One operating environment. Every workspace uses Core orchestration, the same capability
            registry, policy engine and memory. · Core {coreState.toLowerCase()}
          </p>
        </div>
        <div className="launcher__summary">
          <span className="launcher__pill launcher__pill--ok">{counts.available ?? 0} available</span>
          <span className="launcher__pill launcher__pill--warn">{counts.degraded ?? 0} degraded</span>
          <span className="launcher__pill launcher__pill--bad">{counts.unavailable ?? 0} unavailable</span>
          <button type="button" className="launcher__refresh" disabled={loading}
                  onClick={() => void load(undefined, true)}>
            {loading ? 'Probing…' : 'Re-probe'}
          </button>
        </div>
      </header>

      <div className="launcher__toolbar" role="search">
        <input
          className="launcher__search"
          aria-label="Find a workspace"
          placeholder="Find a workspace, capability or category…"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
        <div className="launcher__filters" role="group" aria-label="Filter by availability">
          {(['all', 'available', 'degraded', 'unavailable'] as const).map((value) => (
            <button
              key={value}
              type="button"
              className={cn('launcher__filter', availabilityFilter === value && 'launcher__filter--active')}
              aria-pressed={availabilityFilter === value}
              onClick={() => setAvailabilityFilter(value)}
            >
              {value === 'all' ? 'All' : availabilityLabel[value]}
            </button>
          ))}
        </div>
      </div>

      {error && (
        <div className="launcher__error" role="alert">
          Workspace registry unavailable: {error}.{' '}
          <a href={`${apiUrl('/api/workspaces')}`} target="_blank" rel="noreferrer">Inspect the raw response</a>
        </div>
      )}

      {(pinnedItems.length > 0 || recentItems.length > 0) && !query && (
        <section className="launcher__section launcher__section--shortcuts">
          <div className="launcher__section-head">
            <h2>{pinnedItems.length > 0 ? 'Pinned' : 'Recent'}</h2>
            <span className="launcher__section-note">Stored on this device · availability is live</span>
          </div>
          <div ref={gridRef} onKeyDown={onKeyDown}>
            <Tiles dense items={pinnedItems.length > 0 ? pinnedItems : recentItems}
                   onOpen={open} onPin={togglePinned} pinned={pinned} />
          </div>
        </section>
      )}

      {!snapshot && loading && <div className="launcher__loading">Reading the workspace registry…</div>}
      {snapshot && filtered.length === 0 && (
        <div className="launcher__loading">No workspace matches “{query}”.</div>
      )}

      <div ref={gridRef} onKeyDown={onKeyDown} className="launcher__sections">
        {categories.map((category) => (
          <section key={category} className="launcher__section">
            <div className="launcher__section-head">
              <h2>{category}</h2>
              <span className="launcher__section-note">
                {filtered.filter((item) => item.category === category).length} workspaces
              </span>
            </div>
            <Tiles
              items={filtered.filter((item) => item.category === category)}
              onOpen={open}
              onPin={togglePinned}
              pinned={pinned}
            />
          </section>
        ))}
      </div>
    </div>
  );
}
