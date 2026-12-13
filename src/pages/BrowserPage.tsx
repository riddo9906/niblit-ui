import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import '../browser.css';
import { cn } from '../lib/utils';
import { apiUrl } from '../config/api';
import {
  browserApi,
  type InspectionRecord,
  type MemoryProposal,
  type ResearchSummary,
  type TraceSummary,
} from '../services/browserApi';
import {
  getBrowserHost,
  type BrowserHost,
  type InspectionPayload,
  type PageLoadEvent,
} from '../services/desktopBrowser';

/**
 * Niblit Browser Workspace.
 *
 * Rendering is owned by the host adapter: in the packaged desktop each tab is a
 * real embedded WebView2 view created by Rust; in a plain browser the workspace
 * shows a labelled sandboxed preview instead and says the packaged runtime is
 * required. Core owns tab/session metadata, research initiation and memory
 * admission; nothing on this page is a fabricated status.
 */

const SEARCH_PROVIDER = import.meta.env.VITE_NIBLIT_SEARCH_URL || 'https://duckduckgo.com/?q=';
const HOME = 'https://en.wikipedia.org/wiki/Steel';

/**
 * The open tabs of this window. It lives in `sessionStorage` so leaving the
 * Browser workspace hides the embedded views instead of throwing them away:
 * coming back finds the same tab ids, so the same live pages are shown again.
 */
const VIEW_STATE_KEY = 'niblit.browser.workspace.v1';

interface SavedBrowser {
  sessionId: string;
  activeId: string;
  tabs: Array<{ tabId: string; url: string; title: string }>;
}

function readSavedBrowser(): SavedBrowser | null {
  try {
    const raw = window.sessionStorage.getItem(VIEW_STATE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as SavedBrowser;
    if (!parsed || typeof parsed.sessionId !== 'string' || !Array.isArray(parsed.tabs) || parsed.tabs.length === 0) {
      return null;
    }
    const tabs = parsed.tabs.filter((tab) => tab && typeof tab.tabId === 'string' && tab.tabId);
    if (!tabs.length) return null;
    return {
      sessionId: parsed.sessionId,
      activeId: tabs.some((tab) => tab.tabId === parsed.activeId) ? parsed.activeId : tabs[0].tabId,
      tabs,
    };
  } catch {
    return null;
  }
}

interface Tab {
  tabId: string;
  sessionId: string;
  title: string;
  url: string;
  state: 'creating' | 'loading' | 'ready' | 'error';
  loading: boolean;
  secure: boolean;
  error?: string | null;
}

function normalizeTarget(input: string): string {
  const value = input.trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(value)) return `https://${value}`;
  return `${SEARCH_PROVIDER}${encodeURIComponent(value)}`;
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });
}

/**
 * The panel rectangle in window coordinates. The child view is positioned
 * against the window, while `getBoundingClientRect` is relative to the scrolled
 * viewport, so the scroll offset is added back in.
 */
function viewportBounds(element: HTMLElement | null): { x: number; y: number; width: number; height: number } | null {
  if (!element) return null;
  const rect = element.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return null;
  return {
    x: rect.left + window.scrollX,
    y: rect.top + window.scrollY,
    width: rect.width,
    height: rect.height,
  };
}

function originOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

export default function BrowserPage() {
  const [params, setParams] = useSearchParams();
  const savedRef = useRef<SavedBrowser | null>(readSavedBrowser());
  const [host, setHost] = useState<BrowserHost | null>(null);
  const [sessionId, setSessionId] = useState<string>(savedRef.current?.sessionId ?? '');
  const [tabs, setTabs] = useState<Tab[]>(() => (savedRef.current?.tabs ?? []).map((tab) => ({
    tabId: tab.tabId, sessionId: savedRef.current?.sessionId ?? '', title: tab.title || originOf(tab.url),
    url: tab.url, state: 'ready', loading: false, secure: tab.url.startsWith('https://'), error: null,
  })));
  const [activeId, setActiveId] = useState<string>(savedRef.current?.activeId ?? '');
  const [address, setAddress] = useState<string>(() => {
    const saved = savedRef.current;
    return saved?.tabs.find((tab) => tab.tabId === saved.activeId)?.url ?? HOME;
  });
  const [panelOpen, setPanelOpen] = useState(params.get('panel') === '1');
  const [panelWidth, setPanelWidth] = useState(340);
  const [pageInfo, setPageInfo] = useState<InspectionRecord | null>(null);
  const [pageLinks, setPageLinks] = useState<Array<{ href: string; text: string }>>([]);
  const [selection, setSelection] = useState('');
  const [research, setResearch] = useState<ResearchSummary['result'] | null>(null);
  const [researchId, setResearchId] = useState('');
  const [researchBusy, setResearchBusy] = useState(false);
  const [proposal, setProposal] = useState<MemoryProposal | null>(null);
  const [memory, setMemory] = useState<{ memory_id: string; version: number } | null>(null);
  const [trace, setTrace] = useState<TraceSummary | null>(null);
  const [cloud, setCloud] = useState<{ available: boolean; reason: string } | null>(null);
  const [semantic, setSemantic] = useState<{ available: boolean; model_id?: string } | null>(null);
  const [notice, setNotice] = useState<string>('');
  const [error, setError] = useState<string>('');
  const [zoom, setZoom] = useState(1);
  const viewportRef = useRef<HTMLDivElement>(null);
  const pendingInspection = useRef<string>('');
  const handledUrl = useRef<string>('');
  const created = useRef<Set<string>>(new Set());
  const creating = useRef<Map<string, Promise<void>>>(new Map());
  const sessionRef = useRef(savedRef.current?.sessionId ?? '');
  const hostRef = useRef<BrowserHost | null>(null);
  const tabsRef = useRef<Tab[]>([]);
  tabsRef.current = tabs;

  const activeTab = useMemo(() => tabs.find((tab) => tab.tabId === activeId) ?? tabs[0], [tabs, activeId]);

  const patchTab = useCallback((tabId: string, patch: Partial<Tab>) => {
    setTabs((current) => current.map((tab) => (tab.tabId === tabId ? { ...tab, ...patch } : tab)));
  }, []);

  // ── host wiring ────────────────────────────────────────────────────────
  useEffect(() => {
    let disposed = false;
    const unsubscribers: Array<() => void> = [];
    (async () => {
      const resolved = await getBrowserHost();
      if (disposed) return;
      hostRef.current = resolved;
      setHost(resolved);
      unsubscribers.push(await resolved.onPageLoad((event: PageLoadEvent) => {
        const loading = /Started/i.test(event.event);
        patchTab(event.tab_id, { state: loading ? 'loading' : 'ready', loading, url: event.url });
        if (!loading) {
          void refreshTabMetadata(event.tab_id);
        }
      }));
      unsubscribers.push(await resolved.onPopup((event) => {
        setNotice(`Page requested a popup: ${event.url}. Opened as a Niblit tab instead.`);
        void openTab(event.url);
      }));
      unsubscribers.push(await resolved.onInspection((payload: InspectionPayload) => {
        if (payload.request_id && payload.request_id !== pendingInspection.current) return;
        setSelection(payload.selected_text || '');
        setPageLinks(payload.links || []);
        void recordInspection(payload);
      }));
    })().catch((exc: Error) => setError(exc.message));
    return () => {
      disposed = true;
      unsubscribers.forEach((off) => off());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The host refuses every download; say so instead of failing silently.
  useEffect(() => {
    if (!host || host.kind !== 'tauri') return;
    let off: (() => void) | undefined;
    void (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      off = await listen<{ tab_id: string; url: string }>('browser://download-refused', (event) => {
        setNotice(`Download refused: ${event.payload.url}. The browser workspace does not save files yet.`);
      });
    })().catch(() => undefined);
    return () => { off?.(); };
  }, [host]);

  useEffect(() => {
    browserApi.internetCapabilities()
      .then((caps) => { setCloud(caps.cloud); setSemantic(caps.semantic_index); })
      .catch(() => undefined);
  }, []);

  // ── session bootstrap ──────────────────────────────────────────────────
  useEffect(() => {
    // A restored workspace keeps its Core session and tab ids; only a fresh
    // visit asks Core for a new session and tab.
    if (savedRef.current) return;
    let cancelled = false;
    (async () => {
      try {
        const session = await browserApi.createSession('browser-workspace');
        if (cancelled) return;
        sessionRef.current = session.session_id;
        setSessionId(session.session_id);
        const tab = await browserApi.createTab(session.session_id, HOME);
        if (cancelled) return;
        const initial: Tab = {
          tabId: tab.tab_id, sessionId: session.session_id, title: tab.title,
          url: HOME, state: 'loading', loading: true,
          secure: HOME.startsWith('https://'), error: null,
        };
        setTabs([initial]);
        setActiveId(tab.tab_id);
        setAddress(HOME);
      } catch (exc) {
        setError(`Core browser coordination unavailable: ${exc instanceof Error ? exc.message : String(exc)}`);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  // ── bounds + webview lifecycle ─────────────────────────────────────────
  useEffect(() => {
    if (!host || host.kind !== 'tauri' || !activeTab) return;
    const element = viewportRef.current;
    if (!element) return;
    let frame = 0;
    const sync = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(async () => {
        const bounds = viewportBounds(element);
        if (!bounds) return;
        try {
          if (!created.current.has(activeTab.tabId)) {
            // ResizeObserver and the first layout pass can both run before the
            // create promise resolves; one create per tab is enough and a
            // duplicate label is rejected by the runtime.
            let pending = creating.current.get(activeTab.tabId);
            if (!pending) {
              pending = host.create(activeTab.tabId, activeTab.url || HOME, bounds)
                .then(() => { created.current.add(activeTab.tabId); })
                .finally(() => { creating.current.delete(activeTab.tabId); });
              creating.current.set(activeTab.tabId, pending);
            }
            await pending;
          } else {
            await host.show(activeTab.tabId);
            await host.setBounds(activeTab.tabId, bounds);
          }
        } catch (exc) {
          setError(exc instanceof Error ? exc.message : String(exc));
        }
      });
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    window.addEventListener('resize', sync);
    // A scroll or a late layout change moves the panel without resizing it, so
    // the bounds are re-checked on a slow tick as well. The page must never sit
    // over the toolbar, the sidebar or another workspace.
    const tick = window.setInterval(sync, 500);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', sync);
      window.clearInterval(tick);
      window.cancelAnimationFrame(frame);
    };
  }, [host, activeTab, panelWidth, panelOpen]);

  // Hide inactive webviews so one tab never renders over another.
  useEffect(() => {
    if (!host || host.kind !== 'tauri') return;
    tabs.forEach((tab) => {
      if (tab.tabId !== activeId && created.current.has(tab.tabId)) {
        void host.hide(tab.tabId).catch(() => undefined);
      }
    });
  }, [host, activeId, tabs]);

  useEffect(() => {
    if (!host || host.kind !== 'tauri') return;
    // Closing the window ends the views; leaving the workspace only hides them.
    const closeAll = () => { void host.closeAll().catch(() => undefined); };
    window.addEventListener('pagehide', closeAll);
    return () => {
      window.removeEventListener('pagehide', closeAll);
      tabsRef.current.forEach((tab) => { void host.hide(tab.tabId).catch(() => undefined); });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host]);

  // Remember the open tabs so coming back to the workspace shows the same pages
  // in the same place instead of a blank panel.
  useEffect(() => {
    if (!sessionRef.current || tabs.length === 0) return;
    try {
      const saved: SavedBrowser = {
        sessionId: sessionRef.current,
        activeId,
        tabs: tabs.map((tab) => ({ tabId: tab.tabId, url: tab.url, title: tab.title })),
      };
      window.sessionStorage.setItem(VIEW_STATE_KEY, JSON.stringify(saved));
    } catch { /* a full quota must never break browsing */ }
  }, [tabs, activeId, sessionId]);

  useEffect(() => {
    if (activeTab?.url) setAddress(activeTab.url);
    if (activeTab?.url.startsWith('https://')) setAddress(activeTab.url);
  }, [activeTab?.tabId, activeTab?.url]);

  useEffect(() => {
    if (params.get('panel') === '1') setPanelOpen(true);
  }, [params]);

  // A Search result can hand a source directly to this workspace.
  useEffect(() => {
    const target = params.get('url');
    if (!target || handledUrl.current === target) return;
    handledUrl.current = target;
    setAddress(target);
    void openTab(target);
  }, [params]);

  // ── Core operations ────────────────────────────────────────────────────
  const recordInspection = useCallback(async (payload: InspectionPayload) => {
    try {
      const record = await browserApi.inspect({
        session_id: sessionRef.current,
        tab_id: payload.tab_id,
        request_id: payload.request_id,
        url: payload.url,
        title: payload.title,
        ready_state: payload.ready_state,
        selected_text: payload.selected_text,
        main_text: payload.main_text,
        links: payload.links,
        metadata: payload.metadata,
      });
      setPageInfo(record);
      patchTab(payload.tab_id, {
        title: payload.title || originOf(payload.url),
        url: payload.url,
        state: 'ready',
        loading: false,
        secure: payload.url.startsWith('https://'),
      });
      if (sessionRef.current && payload.url) {
        await browserApi.updateTab(sessionRef.current, payload.tab_id, {
          url: payload.url, title: payload.title, state: 'ready', event: 'browser.page.loaded',
        }).catch(() => undefined);
      }
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  }, [patchTab, sessionId]);

  const inspectActive = useCallback(async (reason: 'manual' | 'page-load' = 'manual') => {
    if (!host || !activeTab) return;
    if (host.kind !== 'tauri') {
      setNotice('Page inspection needs the packaged Niblit desktop runtime: a sandboxed preview cannot be inspected.');
      return;
    }
    const requestId = `inspection-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    pendingInspection.current = requestId;
    try {
      await host.inspect(activeTab.tabId, requestId);
      if (reason === 'manual') setNotice('Inspection requested from the active tab.');
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  }, [host, activeTab]);

  async function refreshTabMetadata(tabId: string) {
    const requestId = `inspection-${Date.now().toString(36)}-meta`;
    pendingInspection.current = requestId;
    try {
      await hostRef.current?.inspect(tabId, requestId);
    } catch {
      /* inspection is best-effort; navigation events still update the tab */
    }
  }

  // ── tabs ───────────────────────────────────────────────────────────────
  async function openTab(url?: string) {
    if (!sessionRef.current) return;
    try {
      const tab = await browserApi.createTab(sessionRef.current, url || '');
      const createdTab: Tab = {
        tabId: tab.tab_id, sessionId, title: tab.title, url: url || '',
        state: url ? 'loading' : 'ready', loading: Boolean(url), secure: Boolean(url?.startsWith('https://')),
      };
      setTabs((current) => [...current, createdTab]);
      setActiveId(tab.tab_id);
      setAddress(url || '');
      setPageInfo(null);
      if (url && host && host.kind === 'tauri') {
        const bounds = viewportBounds(viewportRef.current);
        if (bounds && !creating.current.has(tab.tab_id) && !created.current.has(tab.tab_id)) {
          const pending = host.create(tab.tab_id, url, bounds)
            .then(() => { created.current.add(tab.tab_id); })
            .finally(() => { creating.current.delete(tab.tab_id); });
          creating.current.set(tab.tab_id, pending);
          await pending.catch(() => undefined);
        }
      }
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  }

  async function activate(tabId: string) {
    setActiveId(tabId);
    const tab = tabs.find((item) => item.tabId === tabId);
    if (tab?.url) setAddress(tab.url);
    setPageInfo(null);
    setProposal(null);
    if (!sessionId) return;
    await browserApi.activateTab(sessionId, tabId).catch(() => undefined);
    if (host?.kind === 'tauri') await host.show(tabId).catch(() => undefined);
  }

  async function closeTab(tabId: string) {
    if (!sessionId) return;
    try {
      const result = await browserApi.closeTab(sessionId, tabId);
      if (host?.kind === 'tauri') {
        await host.close(tabId).catch(() => undefined);
        created.current.delete(tabId);
      }
      const remaining = tabs.filter((tab) => tab.tabId !== tabId);
      setTabs(remaining);
      if (tabId === activeId) setActiveId(result.active_tab_id);
      if (remaining.length === 0) await openTab();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  }

  async function navigate(target: string) {
    const url = normalizeTarget(target);
    if (!url || !activeTab || !sessionId) return;
    setAddress(url);
    patchTab(activeTab.tabId, { url, state: 'loading', loading: true, error: null });
    try {
      if (host?.kind === 'tauri') {
        await host.navigate(activeTab.tabId, url);
      }
      await browserApi.updateTab(sessionId, activeTab.tabId, {
        url, state: 'loading', event: 'browser.navigation.started',
      });
    } catch (exc) {
      patchTab(activeTab.tabId, { state: 'error', error: exc instanceof Error ? exc.message : String(exc) });
    }
  }

  async function hostAction(action: 'back' | 'forward' | 'reload' | 'stop') {
    if (!host || !activeTab) return;
    if (host.kind !== 'tauri') {
      const frame = document.getElementById(`preview-${activeTab.tabId}`) as HTMLIFrameElement | null;
      if (action === 'reload' && frame) frame.src = frame.src;
      if (action !== 'reload') setNotice('History controls require the packaged desktop runtime.');
      return;
    }
    await host[action](activeTab.tabId).catch((exc: Error) => setError(exc.message));
  }

  async function applyZoom(next: number) {
    setZoom(next);
    if (host && activeTab) await host.zoom(activeTab.tabId, next).catch(() => undefined);
  }

  // ── research ───────────────────────────────────────────────────────────
  async function researchPage() {
    if (!sessionId || !activeTab?.url) {
      setNotice('Open a page before starting research.');
      return;
    }
    setResearchBusy(true);
    setResearch(null);
    setTrace(null);
    setError('');
    try {
      const started = await browserApi.researchPage(sessionId, activeTab.tabId);
      setResearchId(started.research_id);
      setNotice(`Research ${started.research_id} accepted. Core is acquiring the source independently.`);
      for (let attempt = 0; attempt < 60; attempt += 1) {
        await sleep(2000);
        const result = await browserApi.research(started.research_id);
        if (!result) continue;
        setResearch(result);
        if (['completed', 'partial', 'failed'].includes(result.status)) {
          const traceId = result.provenance?.trace_id;
          if (traceId) setTrace(await browserApi.trace(traceId).catch(() => null));
          break;
        }
      }
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setResearchBusy(false);
    }
  }

  // ── memory ─────────────────────────────────────────────────────────────
  async function proposeSelection() {
    // Core bounds a selection; send an explicit excerpt rather than a whole page.
    const quote = (selection || '').trim().slice(0, 2000);
    if (!sessionRef.current || !activeTab) return;
    if (!quote) {
      setNotice('Select text in the page, then inspect the page so the selection is captured.');
      return;
    }
    try {
      const created = await browserApi.memoryProposal(sessionId, activeTab.tabId, quote);
      setProposal(created);
      setNotice('Proposal created. Review it before admission — a selection is not a verified claim.');
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  }

  async function admitProposal() {
    if (!proposal) return;
    try {
      const record = await browserApi.admitMemory(proposal);
      setMemory(record.memory);
      setProposal(null);
      setNotice(`Memory ${record.memory.memory_id} v${record.memory.version} created as ${record.classification}.`);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  }

  function askNiblit() {
    if (!cloud?.available) {
      setNotice(`Cloud chat synthesis is unavailable (${cloud?.reason || 'not configured'}). ` +
        'Use “Research this page” for extractive, citation-validated output, or “Extract claims” for evidence only.');
      return;
    }
    setNotice('Cloud reported a chat model. Synthesis still requires the research pipeline to return validated evidence.');
  }

  // ── panel resize ───────────────────────────────────────────────────────
  const dragState = useRef<{ startX: number; startWidth: number } | null>(null);
  useEffect(() => {
    function move(event: MouseEvent) {
      if (!dragState.current) return;
      const delta = dragState.current.startX - event.clientX;
      setPanelWidth(Math.max(280, Math.min(680, dragState.current.startWidth + delta)));
    }
    function up() { dragState.current = null; }
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
  }, []);

  const resolvedCount = research?.citations?.filter((citation) => citation.resolved).length ?? 0;
  const passageCount = research?.documents?.reduce((total, doc) => total + (doc.passage_count || 0), 0) ?? 0;

  return (
    <div className="bw-page">
      <div className="bw-tabstrip" role="tablist" aria-label="Browser tabs">
        {tabs.map((tab) => (
          <button
            key={tab.tabId}
            role="tab"
            aria-selected={tab.tabId === activeTab?.tabId}
            className={cn('bw-tab', tab.tabId === activeTab?.tabId && 'bw-tab--active')}
            onClick={() => void activate(tab.tabId)}
            title={tab.url || tab.title}
          >
            <span className={cn('bw-tab__dot', tab.loading && 'bw-tab__dot--loading', tab.state === 'error' && 'bw-tab__dot--error')} />
            <span className="bw-tab__title">{tab.title || originOf(tab.url) || 'New tab'}</span>
            <span
              role="button"
              tabIndex={0}
              className="bw-tab__close"
              aria-label={`Close ${tab.title || 'tab'}`}
              onClick={(event) => { event.stopPropagation(); void closeTab(tab.tabId); }}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.stopPropagation(); void closeTab(tab.tabId); } }}
            >×</span>
          </button>
        ))}
        <button type="button" className="bw-tab-new" onClick={() => void openTab()} aria-label="New tab">+</button>
        <span className="bw-tabstrip__spacer" />
        <button
          type="button"
          className={cn('bw-panel-toggle', panelOpen && 'bw-panel-toggle--on')}
          onClick={() => { const next = !panelOpen; setPanelOpen(next); setParams(next ? { panel: '1' } : {}); }}
          aria-pressed={panelOpen}
        >
          {panelOpen ? '✕ Niblit panel' : 'Niblit panel'}
        </button>
      </div>

      <div className="bw-toolbar">
        <button type="button" className="bw-icon" onClick={() => void hostAction('back')} aria-label="Back">←</button>
        <button type="button" className="bw-icon" onClick={() => void hostAction('forward')} aria-label="Forward">→</button>
        <button type="button" className="bw-icon" onClick={() => void hostAction('reload')} aria-label="Reload">↻</button>
        <button type="button" className="bw-icon" onClick={() => void hostAction('stop')} aria-label="Stop loading">✕</button>
        <span className={cn('bw-lock', activeTab?.secure ? 'bw-lock--secure' : 'bw-lock--open')} title={activeTab?.secure ? 'https' : 'not secure'}>
          {activeTab?.secure ? '🔒' : '⚠'}
        </span>
        <form
          className="bw-address"
          onSubmit={(event) => { event.preventDefault(); void navigate(address); }}
        >
          <input
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder="Search or enter an address"
            aria-label="Address bar"
            spellCheck={false}
          />
        </form>
        <label className="bw-zoom">
          Zoom
          <input
            type="range" min={0.5} max={2} step={0.1} value={zoom}
            onChange={(event) => void applyZoom(Number(event.target.value))}
          />
        </label>
        <button type="button" className="bw-icon" onClick={() => void inspectActive()} aria-label="Inspect page">ⓘ</button>
      </div>

      {notice && (
        <div className="bw-notice" role="status">
          {notice}
          <button type="button" className="bw-notice__close" onClick={() => setNotice('')}>×</button>
        </div>
      )}
      {error && (
        <div className="bw-error" role="alert">
          {error}
          <button type="button" className="bw-notice__close" onClick={() => setError('')}>×</button>
        </div>
      )}

      <div className={cn('bw-body', panelOpen && 'bw-body--panel')}>
        <div className="bw-viewport-wrap">
          <div className="bw-viewport" ref={viewportRef}>
            {host?.kind !== 'tauri' && activeTab && (
              activeTab.url ? (
                <>
                  <div className="bw-fallback-banner">
                    Development preview: a sandboxed iframe, because the embedded WebView2 host is only
                    available in the packaged desktop application. Sites that refuse framing
                    (X-Frame-Options / CSP) will not render here.
                  </div>
                  <iframe
                    key={activeTab.tabId}
                    id={`preview-${activeTab.tabId}`}
                    className="bw-iframe"
                    src={activeTab.url}
                    title={activeTab.title}
                    sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
                    referrerPolicy="no-referrer"
                  />
                </>
              ) : (
                <div className="bw-empty">Enter an address to browse.</div>
              )
            )}
            {host?.kind === 'tauri' && !activeTab?.url && (
              <div className="bw-empty">This tab is empty. Enter an address above.</div>
            )}
            {!host && <div className="bw-empty">Connecting to the browser host…</div>}
          </div>
          {activeTab?.state === 'error' && (
            <div className="bw-viewport-error">
              Navigation failed: {activeTab.error || 'unknown error'}. <button type="button" onClick={() => void hostAction('reload')}>Retry</button>
            </div>
          )}
        </div>

        {panelOpen && (
          <>
            <div
              className="bw-resizer"
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(event) => { dragState.current = { startX: event.clientX, startWidth: panelWidth }; }}
            />
            <aside className="bw-panel" style={{ width: panelWidth }}>
              <div className="bw-panel__section">
                <div className="bw-panel__title">Page information</div>
                <div className="bw-kv"><span>Title</span><strong>{pageInfo?.title || activeTab?.title || '—'}</strong></div>
                <div className="bw-kv"><span>URL</span><strong title={activeTab?.url}>{activeTab?.url || '—'}</strong></div>
                <div className="bw-kv"><span>State</span><strong>{activeTab?.state || '—'}</strong></div>
                <div className="bw-kv"><span>Selection</span><strong>{(pageInfo?.selected_text || selection || '').slice(0, 80) || '—'}</strong></div>
                <div className="bw-kv"><span>Main text</span><strong>{pageInfo ? `${pageInfo.main_text_chars} chars` : 'not inspected'}</strong></div>
                <div className="bw-kv"><span>Trust</span><strong>untrusted page content</strong></div>
                <div className="bw-panel__row">
                  <button type="button" className="bw-btn" onClick={() => void inspectActive()} disabled={host?.kind !== 'tauri'}>
                    Inspect page
                  </button>
                  <button type="button" className="bw-btn" onClick={() => void proposeSelection()} disabled={!selection && !pageInfo}>
                    Save selection
                  </button>
                </div>
              </div>

              <div className="bw-panel__section">
                <div className="bw-panel__title">Niblit</div>
                <div className="bw-panel__row">
                  <button type="button" className="bw-btn bw-btn--primary" onClick={() => void researchPage()} disabled={researchBusy || !activeTab?.url}>
                    {researchBusy ? 'Researching…' : 'Research this page'}
                  </button>
                  <button type="button" className="bw-btn" onClick={askNiblit}>Ask Niblit</button>
                </div>
                <div className="bw-panel__status">
                  <span className={cn('bw-chip', cloud?.available ? 'bw-chip--ok' : 'bw-chip--off')}>
                    Cloud {cloud?.available ? 'available' : 'unavailable'}
                  </span>
                  <span className={cn('bw-chip', semantic?.available ? 'bw-chip--ok' : 'bw-chip--off')}>
                    Embeddings {semantic?.available ? 'verified' : 'unavailable'}
                  </span>
                </div>
                {cloud && !cloud.available && (
                  <p className="bw-hint">Cloud chat synthesis: {cloud.reason}. Research extraction remains local, extractive and citation-validated.</p>
                )}
                {semantic?.model_id && <p className="bw-hint">Embedding model: {semantic.model_id}</p>}
              </div>

              {researchId && (
                <div className="bw-panel__section">
                  <div className="bw-panel__title">Research</div>
                  <div className="bw-kv"><span>ID</span><strong>{researchId}</strong></div>
                  <div className="bw-kv"><span>Status</span><strong>{research?.status || 'accepted'}</strong></div>
                  {research && (
                    <>
                      <div className="bw-kv"><span>Sources</span><strong>{research.sources?.length ?? 0}</strong></div>
                      <div className="bw-kv"><span>Passages</span><strong>{passageCount}</strong></div>
                      <div className="bw-kv"><span>Claims</span><strong>{research.claims?.length ?? 0}</strong></div>
                      <div className="bw-kv"><span>Citations</span><strong>{resolvedCount} resolved</strong></div>
                      <div className="bw-kv"><span>Retrieval</span><strong>{research.retrieval?.executed_mode || '—'}{research.retrieval?.degraded ? ' (degraded)' : ''}</strong></div>
                      {research.retrieval_evaluation?.metrics && (
                        <div className="bw-kv"><span>Facet coverage</span><strong>{String(research.retrieval_evaluation.metrics.facet_coverage ?? '—')}</strong></div>
                      )}
                      {research.synthesis?.summary && <p className="bw-quote">{research.synthesis.summary.slice(0, 320)}</p>}
                      {trace && (
                        <div className="bw-kv"><span>Trace</span><strong>{trace.span_count} spans · {trace.services.join(', ')}</strong></div>
                      )}
                    </>
                  )}
                  {researchId && (
                    <a className="bw-link" href={apiUrl(`/internet/research/${researchId}`)} target="_blank" rel="noreferrer">Open research record</a>
                  )}
                </div>
              )}

              {proposal && (
                <div className="bw-panel__section bw-panel__section--review">
                  <div className="bw-panel__title">Memory proposal</div>
                  <p className="bw-quote">“{proposal.quote}”</p>
                  <div className="bw-kv"><span>Source</span><strong title={proposal.source_url}>{originOf(proposal.source_url)}</strong></div>
                  <div className="bw-kv"><span>Class</span><strong>{proposal.epistemic.classification}</strong></div>
                  <div className="bw-kv"><span>Digest</span><strong className="bw-mono">{proposal.quote_sha256.slice(0, 16)}…</strong></div>
                  <p className="bw-hint">A selection is an observation, not a verified claim. Admission stores it as user-supplied evidence.</p>
                  <div className="bw-panel__row">
                    <button type="button" className="bw-btn bw-btn--primary" onClick={() => void admitProposal()}>Admit to memory</button>
                    <button type="button" className="bw-btn" onClick={() => setProposal(null)}>Discard</button>
                  </div>
                </div>
              )}

              {memory && (
                <div className="bw-panel__section">
                  <div className="bw-panel__title">Memory</div>
                  <div className="bw-kv"><span>ID</span><strong>{memory.memory_id}</strong></div>
                  <div className="bw-kv"><span>Version</span><strong>{memory.version}</strong></div>
                  <a className="bw-link" href={`/memory?q=${encodeURIComponent(memory.memory_id)}`}>Open memory record</a>
                </div>
              )}

              {pageLinks.length ? (
                <div className="bw-panel__section">
                  <div className="bw-panel__title">Links on page</div>
                  <ul className="bw-links">
                    {pageLinks.slice(0, 12).map((link) => (
                      <li key={link.href}>
                        <button type="button" onClick={() => void openTab(link.href)} title={link.href}>
                          {link.text || link.href}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </aside>
          </>
        )}
      </div>

      <footer className="bw-statusbar">
        <span>Browser: {host ? (host.kind === 'tauri' ? 'embedded WebView2' : 'development preview') : 'connecting'}</span>
        <span className="bw-statusbar__url">{activeTab?.url || 'about:blank'}</span>
        <span>{activeTab?.loading ? 'Loading…' : activeTab?.state === 'error' ? 'Navigation error' : 'Ready'}</span>
        <span>Session: {sessionId ? sessionId.slice(0, 18) : '—'}</span>
        <span>Tabs: {tabs.length}</span>
      </footer>
    </div>
  );
}
