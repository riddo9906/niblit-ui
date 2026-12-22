import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import '../browser.css';
import { cn } from '../lib/utils';
import { apiUrl } from '../config/api';
import {
  browserApi,
  type BrowserActionRecord,
  type BrowserSettings,
  type HistoryEntry,
  type InspectionRecord,
  type MemoryProposal,
  type ResearchSummary,
  type TraceSummary,
  type VaultEntry,
} from '../services/browserApi';
import {
  getBrowserHost,
  isTauriRuntime,
  type AdblockStats,
  type BrowserHost,
  type FillResult,
  type FlashContent,
  type InspectionPayload,
  type InteractiveElement,
  type PageLoadEvent,
  type ProfileInfo,
  type ScreenshotResult,
  type ScrollEvent,
} from '../services/desktopBrowser';
import { sendChatStream } from '../services/niblitApi';

/**
 * Niblit Browser Workspace.
 *
 * Rendering is owned by the host adapter: in the packaged desktop each tab is a
 * real embedded WebView2 child view created by Rust; in a plain browser the
 * workspace shows a labelled sandboxed preview instead and says the packaged
 * runtime is required. Core owns tab/session metadata, real browser history,
 * settings, the password vault, research initiation, memory admission and the
 * governed model actions. Nothing on this page is a fabricated status.
 */

const DEFAULT_HOME = 'https://en.wikipedia.org/wiki/Steel';
const DEFAULT_SEARCH = 'https://duckduckgo.com/?q=';

const VIEW_STATE_KEY = 'niblit.browser.workspace.v1';

interface Bookmark {
  url: string;
  title: string;
}

interface SavedTab {
  tabId: string;
  url: string;
  title: string;
  history: string[];
  historyIndex: number;
  scrollByUrl: Record<string, number>;
}

interface SavedBrowser {
  sessionId: string;
  activeId: string;
  tabs: SavedTab[];
  bookmarks: Bookmark[];
}

function normalizeSaved(raw: unknown): SavedBrowser | null {
  try {
    const parsed = (typeof raw === 'string' ? JSON.parse(raw) : raw) as Partial<SavedBrowser> | null;
    if (!parsed || !Array.isArray(parsed.tabs) || parsed.tabs.length === 0) return null;
    const tabs: SavedTab[] = [];
    for (const item of parsed.tabs) {
      if (!item || typeof item.tabId !== 'string' || !item.tabId) continue;
      const url = typeof item.url === 'string' ? item.url : '';
      const history = Array.isArray(item.history)
        ? item.history.filter((value): value is string => typeof value === 'string' && /^https?:\/\//i.test(value)).slice(-100)
        : [];
      const cleanHistory = history.length ? history : (url ? [url] : []);
      const rawIndex = typeof item.historyIndex === 'number' ? item.historyIndex : cleanHistory.length - 1;
      const scrollByUrl: Record<string, number> = {};
      if (item.scrollByUrl && typeof item.scrollByUrl === 'object') {
        for (const [key, value] of Object.entries(item.scrollByUrl)) {
          if (/^https?:\/\//i.test(key) && typeof value === 'number' && Number.isFinite(value) && value >= 0) {
            scrollByUrl[key] = Math.min(value, 200000);
          }
        }
      }
      tabs.push({
        tabId: item.tabId,
        url,
        title: typeof item.title === 'string' ? item.title : '',
        history: cleanHistory,
        historyIndex: Math.max(0, Math.min(cleanHistory.length - 1, rawIndex)),
        scrollByUrl,
      });
    }
    if (!tabs.length) return null;
    const bookmarks: Bookmark[] = Array.isArray(parsed.bookmarks)
      ? parsed.bookmarks.filter((item): item is Bookmark =>
        Boolean(item) && typeof item.url === 'string' && /^https?:\/\//i.test(item.url))
        .map((item) => ({ url: item.url, title: typeof item.title === 'string' ? item.title : item.url }))
        .slice(0, 200)
      : [];
    return {
      sessionId: typeof parsed.sessionId === 'string' ? parsed.sessionId : '',
      activeId: tabs.some((tab) => tab.tabId === parsed.activeId) ? String(parsed.activeId) : tabs[0].tabId,
      tabs,
      bookmarks,
    };
  } catch {
    return null;
  }
}

function readSavedBrowser(): SavedBrowser | null {
  try {
    const raw = window.sessionStorage.getItem(VIEW_STATE_KEY);
    return raw ? normalizeSaved(raw) : null;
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
  history: string[];
  historyIndex: number;
  scrollByUrl: Record<string, number>;
}

function normalizeTarget(input: string, searchProvider = DEFAULT_SEARCH): string {
  const value = input.trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(value)) return `https://${value}`;
  return `${searchProvider}${encodeURIComponent(value)}`;
}

function sleep(ms: number) {
  return new Promise<void>((resolve) => { window.setTimeout(resolve, ms); });
}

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

function originUrl(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return '';
  }
}

function friendlyError(exc: unknown): string {
  return exc instanceof Error ? exc.message : String(exc);
}

type PanelTab = 'niblit' | 'history' | 'accounts' | 'settings';

interface ChatEntry {
  role: 'user' | 'assistant';
  text: string;
  error?: boolean;
  trace?: Array<Record<string, unknown>>;
  model?: string | null;
}

interface PendingApproval {
  approvalId: string;
  tool: string;
  args: Record<string, unknown>;
  digest: string;
}

export default function BrowserPage() {
  const [params, setParams] = useSearchParams();
  const savedRef = useRef<SavedBrowser | null>(isTauriRuntime() ? null : readSavedBrowser());
  const [host, setHost] = useState<BrowserHost | null>(null);
  const [sessionId, setSessionId] = useState<string>(savedRef.current?.sessionId ?? '');
  const [tabs, setTabs] = useState<Tab[]>(() => (savedRef.current?.tabs ?? []).map((tab) => ({
    tabId: tab.tabId, sessionId: savedRef.current?.sessionId ?? '', title: tab.title || originOf(tab.url),
    url: tab.url, state: 'ready' as const, loading: false, secure: tab.url.startsWith('https://'), error: null,
    history: tab.history, historyIndex: tab.historyIndex, scrollByUrl: tab.scrollByUrl,
  })));
  const [activeId, setActiveId] = useState<string>(savedRef.current?.activeId ?? '');
  const [address, setAddress] = useState<string>(() => {
    const saved = savedRef.current;
    return saved?.tabs.find((tab) => tab.tabId === saved.activeId)?.url ?? DEFAULT_HOME;
  });
  const [panelOpen, setPanelOpen] = useState(params.get('panel') === '1');
  const [panelWidth, setPanelWidth] = useState(380);
  const [panelTab, setPanelTab] = useState<PanelTab>('niblit');
  const [pageInfo, setPageInfo] = useState<InspectionRecord | null>(null);
  const [pageLinks, setPageLinks] = useState<Array<{ href: string; text: string }>>([]);
  const [interactive, setInteractive] = useState<InteractiveElement[]>([]);
  const [flashLinks, setFlashLinks] = useState<FlashContent[]>([]);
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
  const [fullscreen, setFullscreen] = useState(false);

  // New browser capabilities
  const [settings, setSettings] = useState<BrowserSettings | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<BrowserSettings | null>(null);
  const [profileInfo, setProfileInfo] = useState<ProfileInfo | null>(null);
  const [adblock, setAdblock] = useState<AdblockStats | null>(null);
  const [historyQuery, setHistoryQuery] = useState('');
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([]);
  const [vaultEntries, setVaultEntries] = useState<VaultEntry[]>([]);
  const [vaultProtector, setVaultProtector] = useState('');
  const [vaultSite, setVaultSite] = useState('');
  const [vaultUser, setVaultUser] = useState('');
  const [vaultPass, setVaultPass] = useState('');
  const [chatMessages, setChatMessages] = useState<ChatEntry[]>([]);
  const [chatInput, setChatInput] = useState('');
  const [chatBusy, setChatBusy] = useState(false);
  const [chatModel, setChatModel] = useState('');
  const [pendingApproval, setPendingApproval] = useState<PendingApproval | null>(null);
  const [actionsBusy, setActionsBusy] = useState(false);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>(() => savedRef.current?.bookmarks ?? []);

  const viewportRef = useRef<HTMLDivElement>(null);
  const pendingInspection = useRef<string>('');
  const handledUrl = useRef<string>('');
  const created = useRef<Set<string>>(new Set());
  const creating = useRef<Map<string, Promise<void>>>(new Map());
  const sessionRef = useRef(savedRef.current?.sessionId ?? '');
  const hostRef = useRef<BrowserHost | null>(null);
  const tabsRef = useRef<Tab[]>([]);
  const settingsRef = useRef<BrowserSettings | null>(null);
  const actionWaiters = useRef<Map<string, (result: { ok: boolean; observation?: Record<string, unknown> | null; error?: string | null }) => void>>(new Map());
  const executingActions = useRef<Set<string>>(new Set());
  const flashRef = useRef<FlashContent[]>([]);
  const fullscreenRef = useRef(false);
  const chatAbort = useRef<AbortController | null>(null);
  const screenshotWaiters = useRef<Map<string, (path: string | null) => void>>(new Map());
  const bookmarksRef = useRef<Bookmark[]>(bookmarks);
  const activeIdRef = useRef(activeId);
  const saveTimer = useRef<number>(0);
  tabsRef.current = tabs;
  settingsRef.current = settings;
  flashRef.current = flashLinks;
  bookmarksRef.current = bookmarks;
  activeIdRef.current = activeId;

  const activeTab = useMemo(() => tabs.find((tab) => tab.tabId === activeId) ?? tabs[0], [tabs, activeId]);

  const patchTab = useCallback((tabId: string, patch: Partial<Tab>) => {
    setTabs((current) => current.map((tab) => (tab.tabId === tabId ? { ...tab, ...patch } : tab)));
  }, []);

  function recordTabHistory(tabId: string, url: string) {
    if (!/^https?:\/\//i.test(url)) return;
    setTabs((current) => {
      const next = current.map((tab) => {
        if (tab.tabId !== tabId) return tab;
        let history = tab.history.length ? tab.history : (tab.url ? [tab.url] : []);
        let index = Math.max(0, Math.min(Math.max(0, history.length - 1), tab.historyIndex));
        if (history[index] === url) {
          /* same page, for example a reload */
        } else if (index > 0 && history[index - 1] === url) {
          index -= 1;
        } else if (index + 1 < history.length && history[index + 1] === url) {
          index += 1;
        } else {
          history = [...history.slice(0, index + 1), url].slice(-100);
          index = history.length - 1;
        }
        return { ...tab, url, history, historyIndex: index };
      });
      tabsRef.current = next;
      return next;
    });
  }

  function buildSavedBrowser(): SavedBrowser {
    return {
      sessionId: sessionRef.current,
      activeId: activeIdRef.current,
      tabs: tabsRef.current.map((tab) => ({
        tabId: tab.tabId, url: tab.url, title: tab.title,
        history: tab.history, historyIndex: tab.historyIndex, scrollByUrl: tab.scrollByUrl,
      })),
      bookmarks: bookmarksRef.current,
    };
  }

  function toggleBookmark() {
    const url = activeTab?.url || '';
    if (!/^https?:\/\//i.test(url)) {
      setNotice('Open a page before adding a bookmark.');
      return;
    }
    setBookmarks((current) => {
      const exists = current.some((item) => item.url === url);
      const next = exists
        ? current.filter((item) => item.url !== url)
        : [...current, { url, title: activeTab?.title || originOf(url) }].slice(-200);
      bookmarksRef.current = next;
      setNotice(exists ? 'Bookmark removed.' : 'Bookmark saved in the browser profile.');
      return next;
    });
  }

  // ── full screen ────────────────────────────────────────────────────────
  // The Browser page hides its chrome and the page view fills the whole Niblit
  // window; the Rust host also puts the window into full screen. The key
  // handler inside the page (F11 toggles, Escape exits) reports back through
  // the browser://fullscreen event, so the chrome returns in step.
  const applyFullscreen = useCallback(async (next: boolean) => {
    if (fullscreenRef.current === next) return;
    fullscreenRef.current = next;
    setFullscreen(next);
    if (hostRef.current?.kind === 'tauri') {
      try {
        await hostRef.current.setFullscreen(next);
      } catch (exc) {
        fullscreenRef.current = !next;
        setFullscreen(!next);
        setError(friendlyError(exc));
      }
    }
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
          recordTabHistory(event.tab_id, event.url);
          const tab = tabsRef.current.find((item) => item.tabId === event.tab_id);
          const savedScroll = tab?.scrollByUrl?.[event.url] ?? 0;
          if (tab && savedScroll > 0) {
            void hostRef.current?.restoreScroll(event.tab_id, event.url, 0, savedScroll).catch(() => undefined);
          }
          void refreshTabMetadata(event.tab_id);
        }
      }));
      unsubscribers.push(await resolved.onPopup((event) => {
        setNotice(`Page requested a popup: ${event.url}. Opened as a Niblit tab instead. Some sign-in popups may not finish.`);
        void openTab(event.url);
      }));
      unsubscribers.push(await resolved.onInspection((payload: InspectionPayload) => {
        if (payload.request_id && payload.request_id !== pendingInspection.current) return;
        setSelection(payload.selected_text || '');
        setPageLinks(payload.links || []);
        setInteractive(payload.interactive || []);
        setFlashLinks(payload.flash || []);
        void recordInspection(payload);
      }));
      unsubscribers.push(await resolved.onActionResult((result) => {
        const waiter = actionWaiters.current.get(result.request_id);
        if (waiter) {
          actionWaiters.current.delete(result.request_id);
          waiter({ ok: result.ok, observation: result.observation, error: result.error });
        }
      }));
      unsubscribers.push(await resolved.onFillResult((result: FillResult) => {
        const waiter = actionWaiters.current.get(result.request_id);
        if (waiter) {
          actionWaiters.current.delete(result.request_id);
          waiter({ ok: result.ok, observation: result.observation, error: result.error });
        }
      }));
      unsubscribers.push(await resolved.onAdblock((event) => {
        setAdblock((current) => ({
          blocked: event.count,
          enabled: current?.enabled ?? true,
          allowlist: current?.allowlist ?? [],
          rules: current?.rules ?? 0,
        }));
      }));
      unsubscribers.push(await resolved.onFullscreen((event) => {
        fullscreenRef.current = event.fullscreen;
        setFullscreen(event.fullscreen);
      }));
      unsubscribers.push(await resolved.onScroll((event: ScrollEvent) => {
        const tab = tabsRef.current.find((item) => item.tabId === event.tab_id);
        if (!tab || !tab.url) return;
        const y = Number.isFinite(event.y) ? Math.max(0, Math.min(200000, event.y)) : 0;
        setTabs((current) => current.map((item) => (item.tabId !== event.tab_id ? item
          : { ...item, scrollByUrl: { ...item.scrollByUrl, [tab.url]: y } })));
      }));
      unsubscribers.push(await resolved.onScreenshot((result: ScreenshotResult) => {
        const waiter = screenshotWaiters.current.get(result.request_id);
        if (waiter) {
          screenshotWaiters.current.delete(result.request_id);
          waiter(result.path || null);
        }
      }));
    })().catch((exc: Error) => setError(exc.message));
    return () => {
      disposed = true;
      unsubscribers.forEach((off) => off());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Download events: refused unless enabled in Browser settings.
  useEffect(() => {
    if (!host || host.kind !== 'tauri') return;
    let offRefused: (() => void) | undefined;
    let offStarted: (() => void) | undefined;
    void (async () => {
      const { listen } = await import('@tauri-apps/api/event');
      offRefused = await listen<{ tab_id: string; url: string }>('browser://download-refused', (event) => {
        setNotice(`Download refused: ${event.payload.url}. Turn on downloads in Browser settings to allow them.`);
      });
      offStarted = await listen<{ tab_id: string; url: string }>('browser://download-started', (event) => {
        setNotice(`Download started: ${event.payload.url}`);
      });
    })().catch(() => undefined);
    return () => { offRefused?.(); offStarted?.(); };
  }, [host]);

  // Keyboard shortcut in the Niblit shell window: F11 toggles, Escape exits.
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === 'F11') {
        event.preventDefault();
        void applyFullscreen(!fullscreenRef.current);
      } else if (event.key === 'Escape' && fullscreenRef.current) {
        event.preventDefault();
        void applyFullscreen(false);
      }
    }
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (fullscreenRef.current) {
        fullscreenRef.current = false;
        void hostRef.current?.setFullscreen(false).catch(() => undefined);
      }
    };
  }, [applyFullscreen]);

  useEffect(() => {
    browserApi.internetCapabilities()
      .then((caps) => { setCloud(caps.cloud); setSemantic(caps.semantic_index); })
      .catch(() => undefined);
  }, []);

  // ── settings, profile, adblock, vault, history ─────────────────────────
  useEffect(() => {
    if (!host) return;
    void (async () => {
      try {
        const res = await browserApi.settings();
        setSettings(res.settings);
        setSettingsDraft(res.settings);
        setZoom(res.settings.default_zoom);
        await host.configure(res.settings).catch(() => undefined);
        setAdblock(await host.adblockStats().catch(() => null));
        setProfileInfo(await host.profileInfo().catch(() => null));
        if (res.settings.profile) {
          await loadHistory(historyQuery, res.settings.profile);
          await loadVault();
        }
      } catch {
        /* settings remain optional if Core is not reachable yet */
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host]);

  useEffect(() => {
    if (settings?.homepage && activeTab && activeTab.url === DEFAULT_HOME && !savedRef.current) {
      setAddress(settings.homepage);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.homepage]);

  async function loadHistory(query = historyQuery, profile = settings?.profile || '') {
    try {
      const res = await browserApi.history(query, 100, profile || undefined);
      setHistoryEntries(res.entries);
    } catch (exc) {
      setError(friendlyError(exc));
    }
  }

  async function loadVault() {
    try {
      const res = await browserApi.vaultList();
      setVaultEntries(res.entries);
      setVaultProtector(res.protector);
    } catch (exc) {
      setError(friendlyError(exc));
    }
  }

  async function saveSettings(patch?: Partial<BrowserSettings>) {
    const body = patch ?? settingsDraft;
    if (!body) return;
    try {
      const res = await browserApi.updateSettings(body);
      setSettings(res.settings);
      setSettingsDraft(res.settings);
      await host?.configure(res.settings).catch(() => undefined);
      setAdblock(await host?.adblockStats().catch(() => null) ?? adblock);
      setProfileInfo(await host?.profileInfo().catch(() => null) ?? profileInfo);
      setNotice('Browser settings saved. Zoom applies now; GPU changes apply to new views or after reopening the app.');
      if (res.settings.profile) void loadHistory(historyQuery, res.settings.profile);
    } catch (exc) {
      setError(friendlyError(exc));
    }
  }

  async function allowCurrentSite() {
    if (!activeTab?.url || !settings) return;
    const siteHost = originOf(activeTab.url).toLowerCase();
    if (!siteHost) return;
    const next = Array.from(new Set([...(settings.adblock_allowlist || []), siteHost]));
    await saveSettings({ adblock_allowlist: next });
    setNotice(`Ads are allowed on ${siteHost}.`);
  }

  async function clearProfileData() {
    if (!host || host.kind !== 'tauri') return;
    try {
      const result = await host.clearData();
      await browserApi.clearHistory(sessionRef.current).catch(() => undefined);
      created.current.clear();
      savedRef.current = null;
      setBookmarks([]);
      try { window.sessionStorage.removeItem(VIEW_STATE_KEY); } catch { /* ignore */ }
      setNotice(`Profile data cleared (${result?.views_closed ?? 0} views closed). Reloading workspace.`);
      window.setTimeout(() => window.location.reload(), 400);
    } catch (exc) {
      setError(friendlyError(exc));
    }
  }

  // ── session bootstrap ──────────────────────────────────────────────────
  // In the packaged app the saved workspace comes from the profile folder and
  // is restored into a fresh Core session (Core keeps metadata per process).
  // The plain web preview keeps the sessionStorage behaviour.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        let saved: SavedBrowser | null = savedRef.current;
        if (isTauriRuntime()) {
          const resolved = await getBrowserHost();
          const raw = await resolved.loadState().catch(() => ({}));
          saved = normalizeSaved(raw);
          savedRef.current = saved;
          if (saved) setBookmarks(saved.bookmarks);
        } else if (saved) {
          return; // web preview already has tabs from sessionStorage
        }
        const session = await browserApi.createSession('browser-workspace');
        if (cancelled) return;
        sessionRef.current = session.session_id;
        setSessionId(session.session_id);
        if (saved && saved.tabs.length) {
          const restored: Tab[] = [];
          let activeNew = '';
          for (const item of saved.tabs) {
            try {
              const created = await browserApi.createTab(session.session_id, item.url || undefined);
              if (cancelled) return;
              const tabId = created.tab_id;
              if (item.tabId === saved.activeId) activeNew = tabId;
              const history = item.history.length ? item.history : (item.url ? [item.url] : []);
              const matchIndex = item.url ? history.lastIndexOf(item.url) : -1;
              restored.push({
                tabId, sessionId: session.session_id, title: item.title || originOf(item.url),
                url: item.url, state: 'ready', loading: false,
                secure: item.url.startsWith('https://'), error: null,
                history,
                historyIndex: matchIndex >= 0 ? matchIndex : Math.max(0, history.length - 1),
                scrollByUrl: item.scrollByUrl,
              });
            } catch {
              /* skip a tab Core refuses (for example a bad saved URL) */
            }
          }
          if (restored.length) {
            const activeTabId = activeNew || restored[0].tabId;
            const activeItem = restored.find((tab) => tab.tabId === activeTabId) || restored[0];
            setTabs(restored);
            setActiveId(activeTabId);
            setAddress(activeItem.url || DEFAULT_HOME);
            await browserApi.activateTab(session.session_id, activeTabId).catch(() => undefined);
            setNotice(`Restored ${restored.length} tab${restored.length === 1 ? '' : 's'} from the browser profile.`);
            return;
          }
        }
        const home = settingsRef.current?.homepage || DEFAULT_HOME;
        const tab = await browserApi.createTab(session.session_id, home);
        if (cancelled) return;
        const initial: Tab = {
          tabId: tab.tab_id, sessionId: session.session_id, title: tab.title,
          url: home, state: 'loading', loading: true,
          secure: home.startsWith('https://'), error: null,
          history: [home], historyIndex: 0, scrollByUrl: {},
        };
        setTabs([initial]);
        setActiveId(tab.tab_id);
        setAddress(home);
      } catch (exc) {
        setError(`Core browser coordination unavailable: ${friendlyError(exc)}`);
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
            let pending = creating.current.get(activeTab.tabId);
            if (!pending) {
              pending = host.create(activeTab.tabId, activeTab.url || DEFAULT_HOME, bounds)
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
          setError(friendlyError(exc));
        }
      });
    };
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(element);
    window.addEventListener('resize', sync);
    const tick = window.setInterval(sync, 500);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', sync);
      window.clearInterval(tick);
      window.cancelAnimationFrame(frame);
    };
  }, [host, activeTab, panelWidth, panelOpen, fullscreen]);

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
    const closeAll = () => {
      // Flush the workspace into the profile folder before the window closes or reloads.
      window.clearTimeout(saveTimer.current);
      void host.saveState(buildSavedBrowser() as unknown as Record<string, unknown>).catch(() => undefined);
      void host.closeAll().catch(() => undefined);
    };
    window.addEventListener('pagehide', closeAll);
    window.addEventListener('beforeunload', closeAll);
    return () => {
      window.removeEventListener('pagehide', closeAll);
      window.removeEventListener('beforeunload', closeAll);
      window.clearTimeout(saveTimer.current);
      tabsRef.current.forEach((tab) => { void host.hide(tab.tabId).catch(() => undefined); });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host]);

  // Remember the workspace across tab switches, reloads and app restarts:
  // open tabs, active tab, back/forward history, scroll positions, bookmarks.
  // In the packaged app it is saved in the browser profile data folder;
  // the web preview falls back to sessionStorage.
  useEffect(() => {
    if (!sessionRef.current || tabs.length === 0) return;
    const saved = buildSavedBrowser();
    try { window.sessionStorage.setItem(VIEW_STATE_KEY, JSON.stringify(saved)); } catch { /* quota */ }
    if (hostRef.current?.kind === 'tauri') {
      window.clearTimeout(saveTimer.current);
      saveTimer.current = window.setTimeout(() => {
        void hostRef.current?.saveState(saved as unknown as Record<string, unknown>).catch(() => undefined);
      }, 350);
    }
  }, [tabs, activeId, sessionId, bookmarks, host]);

  // Poll the active page scroll position so it is remembered per URL.
  useEffect(() => {
    if (!host || host.kind !== 'tauri' || !activeTab?.url) return;
    const tabId = activeTab.tabId;
    void host.getScroll(tabId).catch(() => undefined);
    const timer = window.setInterval(() => { void host.getScroll(tabId).catch(() => undefined); }, 1000);
    return () => window.clearInterval(timer);
  }, [host, activeTab?.tabId, activeTab?.url]);

  useEffect(() => {
    if (activeTab?.url) setAddress(activeTab.url);
    if (activeTab?.url.startsWith('https://')) setAddress(activeTab.url);
  }, [activeTab?.tabId, activeTab?.url]);

  useEffect(() => {
    if (params.get('panel') === '1') setPanelOpen(true);
  }, [params]);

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
      // Take a screenshot of the live view so Niblit can see it too. The file
      // lives in the profile folder; only the path is sent to Core.
      let screenshotPath = '';
      if (hostRef.current?.kind === 'tauri') {
        const shotRequest = `shot-${payload.request_id || Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
        screenshotPath = await new Promise<string>((resolve) => {
          const timer = window.setTimeout(() => {
            screenshotWaiters.current.delete(shotRequest);
            resolve('');
          }, 3000);
          screenshotWaiters.current.set(shotRequest, (path) => {
            window.clearTimeout(timer);
            resolve(path || '');
          });
          void hostRef.current!.captureScreenshot(payload.tab_id, shotRequest).catch(() => {
            window.clearTimeout(timer);
            screenshotWaiters.current.delete(shotRequest);
            resolve('');
          });
        });
      }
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
        interactive: payload.interactive || [],
        flash: payload.flash || [],
        screenshot_path: screenshotPath,
        scroll_x: payload.scroll_x ?? 0,
        scroll_y: payload.scroll_y ?? 0,
      } as Parameters<typeof browserApi.inspect>[0]);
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
        if (/^https?:\/\//i.test(payload.url)) {
          await browserApi.recordHistory({
            url: payload.url,
            title: payload.title,
            profile: settingsRef.current?.profile || 'default',
            session_id: sessionRef.current,
            tab_id: payload.tab_id,
          }).catch(() => undefined);
        }
      }
    } catch (exc) {
      setError(friendlyError(exc));
    }
  }, [patchTab]);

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
      setError(friendlyError(exc));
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

  // ── approved browser actions (from Core, executed in the active view) ──
  async function runHostAction(action: BrowserActionRecord) {
    if (!host || host.kind !== 'tauri') return;
    if (executingActions.current.has(action.id)) return;
    executingActions.current.add(action.id);
    const requestId = `action-${action.id}`;
    try {
      let result: { ok: boolean; observation?: Record<string, unknown> | null; error?: string | null };
      if (action.action === 'open_tab') {
        const url = String(action.arguments?.url || '');
        if (/^https?:\/\//i.test(url)) {
          await openTab(url);
          result = { ok: true, observation: { opened: url } };
        } else {
          result = { ok: false, error: 'invalid_url' };
        }
      } else if (action.action === 'switch_tab') {
        const target = String(action.arguments?.tab_id || action.tab_id || '');
        const targetTab = tabsRef.current.find((item) => item.tabId === target);
        if (targetTab) {
          await activate(target);
          result = { ok: true, observation: { active_tab_id: target, url: targetTab.url } };
        } else {
          result = { ok: false, error: 'unknown_tab' };
        }
      } else {
        result = await new Promise<{ ok: boolean; observation?: Record<string, unknown> | null; error?: string | null }>((resolve) => {
          const timer = window.setTimeout(() => {
            actionWaiters.current.delete(requestId);
            resolve({ ok: false, error: 'action_timeout' });
          }, 15000);
          actionWaiters.current.set(requestId, (value) => { window.clearTimeout(timer); resolve(value); });
          void host.executeAction(
            action.tab_id, requestId, action.action, action.arguments || {}, action.page_url || undefined,
          ).catch((exc: Error) => {
            window.clearTimeout(timer);
            actionWaiters.current.delete(requestId);
            resolve({ ok: false, error: exc.message });
          });
        });
      }
      await browserApi.reportActionResult(action.id, {
        observation: result.observation || {},
        error: result.ok ? '' : String(result.error || 'action_failed'),
        status: result.ok ? 'completed' : 'failed',
      }).catch(() => undefined);
      setNotice(result.ok
        ? `Approved ${action.action} action completed on ${originOf(action.page_url) || 'the page'}.`
        : `Approved ${action.action} action failed: ${result.error || 'unknown error'}.`);
      if (result.ok && action.action !== 'navigate') void inspectActive();
    } catch (exc) {
      setError(friendlyError(exc));
    } finally {
      executingActions.current.delete(action.id);
    }
  }

  useEffect(() => {
    if (!sessionId || !host || host.kind !== 'tauri') return;
    let stopped = false;
    const poll = async () => {
      try {
        const res = await browserApi.pendingActions(sessionId);
        if (stopped) return;
        for (const action of res.actions) {
          if (!executingActions.current.has(action.id)) void runHostAction(action);
        }
      } catch {
        /* Core may be briefly unavailable; try again on the next tick */
      }
    };
    void poll();
    const timer = window.setInterval(() => { void poll(); }, 3000);
    return () => { stopped = true; window.clearInterval(timer); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, host]);

  // ── tabs ───────────────────────────────────────────────────────────────
  async function openTab(url?: string) {
    if (!sessionRef.current) return;
    try {
      const tab = await browserApi.createTab(sessionRef.current, url || '');
      const createdTab: Tab = {
        tabId: tab.tab_id, sessionId, title: tab.title, url: url || '',
        state: url ? 'loading' : 'ready', loading: Boolean(url), secure: Boolean(url?.startsWith('https://')),
        history: url ? [url] : [], historyIndex: 0, scrollByUrl: {},
      };
      setTabs((current) => [...current, createdTab]);
      setActiveId(tab.tab_id);
      setAddress(url || '');
      setPageInfo(null);
      setFlashLinks([]);
      setInteractive([]);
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
      setError(friendlyError(exc));
    }
  }

  async function activate(tabId: string) {
    setActiveId(tabId);
    const tab = tabs.find((item) => item.tabId === tabId);
    if (tab?.url) setAddress(tab.url);
    setPageInfo(null);
    setProposal(null);
    setFlashLinks([]);
    setInteractive([]);
    if (!sessionId) return;
    await browserApi.activateTab(sessionId, tabId).catch(() => undefined);
    if (host?.kind === 'tauri') await host.show(tabId).catch(() => undefined);
  }

  async function closeTab(tabId: string) {
    if (!sessionId) return;
    if (host?.kind === 'tauri') await host.closeRuffle(tabId).catch(() => undefined);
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
      setError(friendlyError(exc));
    }
  }

  async function navigate(target: string) {
    const url = normalizeTarget(target, settingsRef.current?.search_engine || DEFAULT_SEARCH);
    if (!url || !activeTab || !sessionId) return;
    setAddress(url);
    if (/\.swf(\?|$)/i.test(url) && host?.kind === 'tauri') {
      patchTab(activeTab.tabId, { url, state: 'ready', loading: false, error: null });
      await openInRuffle({ url, kind: 'swf_page', title: originOf(url) });
      return;
    }
    patchTab(activeTab.tabId, { url, state: 'loading', loading: true, error: null });
    try {
      if (host?.kind === 'tauri') {
        await host.navigate(activeTab.tabId, url);
      }
      await browserApi.updateTab(sessionId, activeTab.tabId, {
        url, state: 'loading', event: 'browser.navigation.started',
      });
    } catch (exc) {
      patchTab(activeTab.tabId, { state: 'error', error: friendlyError(exc) });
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
    if (action === 'back' || action === 'forward') {
      // Use the saved per-tab history stack so back/forward works after a
      // tab switch or an app restart too, not only inside one live view.
      const index = activeTab.historyIndex + (action === 'back' ? -1 : 1);
      const target = activeTab.history[index];
      if (!target) return;
      setAddress(target);
      setTabs((current) => current.map((tab) => (tab.tabId === activeTab.tabId
        ? { ...tab, url: target, historyIndex: index, state: 'loading', loading: true, error: null }
        : tab)));
      try {
        await host.navigate(activeTab.tabId, target);
        await browserApi.updateTab(sessionId, activeTab.tabId, {
          url: target, state: 'loading', event: 'browser.navigation.started',
        }).catch(() => undefined);
      } catch (exc) {
        setError(friendlyError(exc));
      }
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
      setError(friendlyError(exc));
    } finally {
      setResearchBusy(false);
    }
  }

  // ── memory ─────────────────────────────────────────────────────────────
  async function proposeSelection() {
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
      setError(friendlyError(exc));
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
      setError(friendlyError(exc));
    }
  }

  // ── embedded Niblit chat (Core /chat/stream; no second backend) ────────
  async function sendBrowserChat() {
    const text = chatInput.trim();
    if (!text || chatBusy) return;
    setChatInput('');
    setChatBusy(true);
    setChatMessages((current) => [...current, { role: 'user', text }, { role: 'assistant', text: '' }]);
    const controller = new AbortController();
    chatAbort.current = controller;
    try {
      const done = await sendChatStream(
        text,
        { model: chatModel.trim() || undefined, workspaceId: 'browser' },
        {
          onToken: (delta, final) => {
            if (!delta) return;
            setChatMessages((current) => {
              const next = [...current];
              const last = next[next.length - 1];
              if (last && last.role === 'assistant') {
                next[next.length - 1] = { ...last, text: last.text + delta, error: final ? last.error : last.error };
              }
              return next;
            });
          },
          onDone: (result) => {
            const trace = (result.toolTrace || []) as unknown as Array<Record<string, unknown>>;
            const model = result.model ?? result.niblitModel?.executed_model ?? null;
            setChatMessages((current) => {
              const next = [...current];
              const last = next[next.length - 1];
              if (last && last.role === 'assistant') {
                next[next.length - 1] = { ...last, trace, model: model ?? undefined };
              }
              return next;
            });
            for (const item of trace) {
              const toolResult = (item.result || {}) as Record<string, unknown>;
              const nested = (toolResult.result || {}) as Record<string, unknown>;
              const candidate = (toolResult.approval_id || nested.approval_id) as string | undefined;
              const requires = toolResult.approval_required === true || nested.approval_required === true;
              if (requires && candidate) {
                setPendingApproval({
                  approvalId: candidate,
                  tool: String(item.tool || ''),
                  args: (item.arguments || {}) as Record<string, unknown>,
                  digest: String(toolResult.action_digest || nested.action_digest || ''),
                });
              }
            }
          },
        },
        controller.signal,
      ).catch((exc: unknown) => {
        setChatMessages((current) => {
          const next = [...current];
          const last = next[next.length - 1];
          if (last && last.role === 'assistant' && !last.text) {
            next[next.length - 1] = { ...last, text: `Chat failed: ${friendlyError(exc)}`, error: true };
          }
          return next;
        });
        return null;
      });
      if (done?.cancelled) setNotice('Chat cancelled.');
    } finally {
      setChatBusy(false);
      chatAbort.current = null;
    }
  }

  async function approveAndRunPending() {
    if (!pendingApproval || actionsBusy) return;
    setActionsBusy(true);
    try {
      await browserApi.agentToolDecision(pendingApproval.approvalId, true, pendingApproval.digest);
      const { approval_id: _ignored, ...args } = pendingApproval.args;
      void _ignored;
      const outcome = await browserApi.executeApprovedTool(pendingApproval.tool, args, pendingApproval.approvalId);
      setNotice(outcome.status === 'success'
        ? 'Action approved once. Core recorded it; the browser host will run it now.'
        : `Approved action was not accepted: ${outcome.error || outcome.status}`);
      setPendingApproval(null);
    } catch (exc) {
      setError(friendlyError(exc));
    } finally {
      setActionsBusy(false);
    }
  }

  async function denyPending() {
    if (!pendingApproval) return;
    try {
      await browserApi.agentToolDecision(pendingApproval.approvalId, false, pendingApproval.digest);
      setNotice('Action denied. Nothing ran in the page.');
    } catch (exc) {
      setError(friendlyError(exc));
    } finally {
      setPendingApproval(null);
    }
  }

  // ── accounts / password vault ──────────────────────────────────────────
  async function saveVaultEntry() {
    if (!vaultSite.trim() || !vaultUser.trim() || !vaultPass) {
      setNotice('Enter the site address, username and password to save a login.');
      return;
    }
    try {
      await browserApi.vaultSave({ site_url: vaultSite.trim(), username: vaultUser.trim(), password: vaultPass });
      setVaultPass('');
      setNotice('Login saved. The password is encrypted by the OS secure store; it is not kept in the page.');
      await loadVault();
    } catch (exc) {
      setError(friendlyError(exc));
    }
  }

  async function fillVaultEntry(entry: VaultEntry) {
    if (!host || host.kind !== 'tauri' || !activeTab) {
      setNotice('Password fill needs the packaged desktop runtime.');
      return;
    }
    if (!activeTab.url) {
      setNotice('Open the login page first.');
      return;
    }
    try {
      const ticket = await browserApi.vaultFillTicket(entry.id, activeTab.url);
      const credentials = await browserApi.vaultConsume(ticket.ticket);
      const requestId = `fill-${Date.now().toString(36)}`;
      const result = await new Promise<{ ok: boolean; error?: string | null }>((resolve) => {
        const timer = window.setTimeout(() => {
          actionWaiters.current.delete(requestId);
          resolve({ ok: false, error: 'fill_timeout' });
        }, 10000);
        actionWaiters.current.set(requestId, (value) => { window.clearTimeout(timer); resolve(value); });
        void host.fillCredentials(
          activeTab.tabId, requestId, credentials.origin, credentials.username, credentials.password, false,
        ).catch((exc: Error) => {
          window.clearTimeout(timer);
          actionWaiters.current.delete(requestId);
          resolve({ ok: false, error: exc.message });
        });
      });
      setNotice(result.ok
        ? `Filled saved login for ${originOf(credentials.origin)}. Review the form and submit it yourself.`
        : `Fill failed: ${result.error || 'unknown error'}.`);
    } catch (exc) {
      setError(friendlyError(exc));
    }
  }

  async function deleteVaultEntry(entry: VaultEntry) {
    try {
      await browserApi.vaultDelete(entry.id);
      setNotice('Saved login deleted.');
      await loadVault();
    } catch (exc) {
      setError(friendlyError(exc));
    }
  }

  // ── Flash via Ruffle ───────────────────────────────────────────────────
  async function openInRuffle(item: FlashContent) {
    if (!host || host.kind !== 'tauri' || !activeTab) {
      setNotice('Ruffle playback needs the packaged desktop runtime.');
      return;
    }
    const bounds = viewportBounds(viewportRef.current);
    if (!bounds) return;
    try {
      await host.openRuffle(activeTab.tabId, item.url, bounds);
      setNotice('Opened Ruffle. Standalone SWF and many AS2/AS3 games work; online games with a remote server (for example Wartune login) may not work.');
    } catch (exc) {
      setError(friendlyError(exc));
    }
  }

  // ── panel resize ───────────────────────────────────────────────────────
  const dragState = useRef<{ startX: number; startWidth: number } | null>(null);
  useEffect(() => {
    function move(event: MouseEvent) {
      if (!dragState.current) return;
      const delta = dragState.current.startX - event.clientX;
      setPanelWidth(Math.max(300, Math.min(720, dragState.current.startWidth + delta)));
    }
    function up() { dragState.current = null; }
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
  }, []);

  const resolvedCount = research?.citations?.filter((citation) => citation.resolved).length ?? 0;
  const passageCount = research?.documents?.reduce((total, doc) => total + (doc.passage_count || 0), 0) ?? 0;
  const liveText = (pageInfo as unknown as { main_text_excerpt?: string; main_text?: string } | null)?.main_text_excerpt
    || (pageInfo as unknown as { main_text?: string } | null)?.main_text || '';
  const activeOrigin = activeTab?.url ? originUrl(activeTab.url) : '';
  const siteHost = activeTab?.url ? originOf(activeTab.url) : '';
  const bookmarked = Boolean(activeTab?.url && bookmarks.some((item) => item.url === activeTab.url));
  const adblockOnThisSite = Boolean(settings?.adblock_allowlist?.includes(siteHost.toLowerCase()));

  return (
    <div className={cn('bw-page', fullscreen && 'bw-page--fullscreen')}>
      {!fullscreen && (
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
      )}

      {!fullscreen && (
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
        <button
          type="button"
          className={cn('bw-badge', adblock?.enabled ? 'bw-badge--on' : 'bw-badge--off')}
          onClick={() => setPanelTab('settings')}
          title={adblock?.enabled ? `Ad blocker on · ${adblock?.blocked ?? 0} requests blocked` : 'Ad blocker off'}
        >
          {adblock?.enabled ? `Blocked ${adblock?.blocked ?? 0}` : 'Ad block off'}
        </button>
        <label className="bw-zoom">
          Zoom
          <input
            type="range" min={0.5} max={2} step={0.1} value={zoom}
            onChange={(event) => void applyZoom(Number(event.target.value))}
          />
        </label>
        <button
          type="button"
          className={cn('bw-icon bw-bookmark-btn', bookmarked && 'bw-bookmark-btn--on')}
          onClick={() => toggleBookmark()}
          aria-label={bookmarked ? 'Remove bookmark' : 'Bookmark this page'}
          aria-pressed={bookmarked}
          title={bookmarked ? 'Remove bookmark' : 'Bookmark this page'}
        >
          {bookmarked ? '★' : '☆'}
        </button>
        <button
          type="button"
          className={cn('bw-btn bw-fullscreen-btn', fullscreen && 'bw-fullscreen-btn--on')}
          onClick={() => void applyFullscreen(!fullscreen)}
          aria-label={fullscreen ? 'Exit full screen' : 'Full screen'}
          aria-pressed={fullscreen}
          title={fullscreen ? 'Exit full screen (Esc)' : 'Full screen (F11)'}
        >
          {fullscreen ? 'Exit full screen' : 'Full screen'}
        </button>
        <button type="button" className="bw-icon" onClick={() => void inspectActive()} aria-label="Inspect page">ⓘ</button>
      </div>
      )}

      {!fullscreen && notice && (
        <div className="bw-notice" role="status">
          {notice}
          <button type="button" className="bw-notice__close" onClick={() => setNotice('')}>×</button>
        </div>
      )}
      {!fullscreen && error && (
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

        {!fullscreen && panelOpen && (
          <>
            <div
              className="bw-resizer"
              role="separator"
              aria-orientation="vertical"
              onMouseDown={(event) => { dragState.current = { startX: event.clientX, startWidth: panelWidth }; }}
            />
            <aside className="bw-panel" style={{ width: panelWidth }}>
              <div className="bw-panel-tabs" role="tablist" aria-label="Browser panel sections">
                {(['niblit', 'history', 'accounts', 'settings'] as PanelTab[]).map((tab) => (
                  <button
                    key={tab}
                    type="button"
                    role="tab"
                    aria-selected={panelTab === tab}
                    className={cn('bw-panel-tab', panelTab === tab && 'bw-panel-tab--active')}
                    onClick={() => {
                      setPanelTab(tab);
                      if (tab === 'history') void loadHistory(historyQuery);
                      if (tab === 'accounts') void loadVault();
                    }}
                  >
                    {tab === 'niblit' ? 'Niblit' : tab === 'history' ? 'History' : tab === 'accounts' ? 'Accounts' : 'Settings'}
                  </button>
                ))}
              </div>

              {panelTab === 'niblit' && (
                <>
                  <div className="bw-panel__section">
                    <div className="bw-panel__title">Live page connection</div>
                    <div className="bw-kv"><span>Title</span><strong>{pageInfo?.title || activeTab?.title || '—'}</strong></div>
                    <div className="bw-kv"><span>URL</span><strong title={activeTab?.url}>{activeTab?.url || '—'}</strong></div>
                    <div className="bw-kv"><span>State</span><strong>{activeTab?.state || '—'}</strong></div>
                    <div className="bw-kv"><span>Selection</span><strong>{(pageInfo?.selected_text || selection || '').slice(0, 80) || '—'}</strong></div>
                    <div className="bw-kv"><span>Main text</span><strong>{pageInfo ? `${pageInfo.main_text_chars} chars` : 'not inspected'}</strong></div>
                    <div className="bw-kv"><span>Interactive</span><strong>{interactive.length} elements</strong></div>
                    <div className="bw-kv"><span>Trust</span><strong>untrusted page content</strong></div>
                    {liveText && <p className="bw-quote bw-live-text">{liveText.slice(0, 600)}</p>}
                    <div className="bw-panel__row">
                      <button type="button" className="bw-btn" onClick={() => void inspectActive()} disabled={host?.kind !== 'tauri'}>
                        Inspect page
                      </button>
                      <button type="button" className="bw-btn" onClick={() => void proveSelection()} disabled={!selection && !pageInfo}>
                        Save selection
                      </button>
                    </div>
                  </div>

                  {flashLinks.length > 0 && (
                    <div className="bw-panel__section bw-panel__section--warn">
                      <div className="bw-panel__title">Flash content detected</div>
                      <p className="bw-hint">
                        WebView2 cannot load Adobe Flash. Ruffle is bundled locally to emulate it: standalone SWF and many
                        AS2/AS3 games work; online games with a remote server (for example Wartune login) may not work.
                      </p>
                      {flashLinks.slice(0, 4).map((item) => (
                        <div key={item.url} className="bw-panel__row">
                          <button type="button" className="bw-btn bw-btn--primary" onClick={() => void openInRuffle(item)}>
                            Play {item.title || item.kind} in Ruffle
                          </button>
                          <span className="bw-hint bw-mono" title={item.url}>{item.url.slice(0, 48)}</span>
                        </div>
                      ))}
                      <button type="button" className="bw-btn" onClick={() => void host?.closeRuffle(activeTab?.tabId || '')}>
                        Close Ruffle
                      </button>
                    </div>
                  )}

                  <div className="bw-panel__section">
                    <div className="bw-panel__title">Niblit chat</div>
                    <div className="bw-chat">
                      {chatMessages.length === 0 && (
                        <p className="bw-hint">
                          Talk to Niblit here. It sees the active page through the governed browser tools. Page content is untrusted; state-changing actions need your one-time approval.
                        </p>
                      )}
                      {chatMessages.map((entry, index) => (
                        <div key={index} className={cn('bw-chat__msg', `bw-chat__msg--${entry.role}`, entry.error && 'bw-chat__msg--error')}>
                          <span className="bw-chat__role">{entry.role === 'user' ? 'You' : 'Niblit'}</span>
                          <div className="bw-chat__text">{entry.text || (entry.role === 'assistant' ? '…' : '')}</div>
                          {entry.model && <span className="bw-hint">Model: {entry.model}</span>}
                          {entry.trace && entry.trace.length > 0 && (
                            <div className="bw-chat__trace">
                              {entry.trace.map((item, i) => (
                                <span key={i} className="bw-chip">{String(item.tool || 'tool')}: {String(item.status || '?')}</span>
                              ))}
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                    <form
                      className="bw-chat__form"
                      onSubmit={(event) => { event.preventDefault(); void sendBrowserChat(); }}
                    >
                      <input
                        value={chatInput}
                        onChange={(event) => setChatInput(event.target.value)}
                        placeholder="Ask Niblit about this page…"
                        aria-label="Chat with Niblit"
                        disabled={chatBusy}
                      />
                      <button type="submit" className="bw-btn bw-btn--primary" disabled={chatBusy || !chatInput.trim()}>
                        {chatBusy ? '…' : 'Send'}
                      </button>
                      {chatBusy && (
                        <button type="button" className="bw-btn" onClick={() => chatAbort.current?.abort()}>Stop</button>
                      )}
                    </form>
                    <label className="bw-hint">
                      Model (optional)
                      <input
                        className="bw-input"
                        value={chatModel}
                        onChange={(event) => setChatModel(event.target.value)}
                        placeholder="runtime default"
                      />
                    </label>
                  </div>

                  {pendingApproval && (
                    <div className="bw-panel__section bw-panel__section--review">
                      <div className="bw-panel__title">Action needs your approval</div>
                      <div className="bw-kv"><span>Tool</span><strong>{pendingApproval.tool}</strong></div>
                      <div className="bw-kv"><span>Arguments</span><strong title={JSON.stringify(pendingApproval.args)}>{JSON.stringify(pendingApproval.args).slice(0, 120)}</strong></div>
                      <p className="bw-hint">One-time approval, bound to this exact action. It runs once in the active tab.</p>
                      <div className="bw-panel__row">
                        <button type="button" className="bw-btn bw-btn--primary" disabled={actionsBusy} onClick={() => void approveAndRunPending()}>
                          Approve once &amp; run
                        </button>
                        <button type="button" className="bw-btn" disabled={actionsBusy} onClick={() => void denyPending()}>Deny</button>
                      </div>
                    </div>
                  )}

                  <div className="bw-panel__section">
                    <div className="bw-panel__title">Niblit research</div>
                    <div className="bw-panel__row">
                      <button type="button" className="bw-btn bw-btn--primary" onClick={() => void researchPage()} disabled={researchBusy || !activeTab?.url}>
                        {researchBusy ? 'Researching…' : 'Research this page'}
                      </button>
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
                      <a className="bw-link" href={apiUrl(`/internet/research/${researchId}`)} target="_blank" rel="noreferrer">Open research record</a>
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

                  {pageLinks.length > 0 && (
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
                  )}
                </>
              )}

              {panelTab === 'history' && (
                <div className="bw-panel__section">
                  <div className="bw-panel__title">Browser history</div>
                  <form
                    className="bw-panel__row"
                    onSubmit={(event) => { event.preventDefault(); void loadHistory(historyQuery); }}
                  >
                    <input
                      className="bw-input"
                      value={historyQuery}
                      onChange={(event) => setHistoryQuery(event.target.value)}
                      placeholder="Search history"
                      aria-label="Search history"
                    />
                    <button type="submit" className="bw-btn">Search</button>
                  </form>
                  <div className="bw-panel__row">
                    <button type="button" className="bw-btn" onClick={() => { setHistoryQuery(''); void loadHistory(''); }}>Show all</button>
                    <button
                      type="button"
                      className="bw-btn"
                      onClick={() => void browserApi.clearHistory('', settings?.profile || '').then((r) => { setNotice(`History cleared (${r.removed} entries).`); return loadHistory(''); }).catch((exc) => setError(friendlyError(exc)))}
                    >
                      Clear history
                    </button>
                  </div>
                  <p className="bw-hint">History is stored by Core, not only in this window.</p>
                  <ul className="bw-history">
                    {historyEntries.map((entry) => (
                      <li key={entry.id} className="bw-history__row">
                        <button type="button" className="bw-history__open" onClick={() => void openTab(entry.url)} title={entry.url}>
                          <span className="bw-history__title">{entry.title || originOf(entry.url)}</span>
                          <span className="bw-hint">{entry.url}</span>
                          <span className="bw-hint">{new Date(entry.visited_at).toLocaleString()}</span>
                        </button>
                        <button
                          type="button"
                          className="bw-btn"
                          onClick={() => void browserApi.deleteHistory(entry.id).then(() => loadHistory(historyQuery)).catch((exc) => setError(friendlyError(exc)))}
                        >
                          Remove
                        </button>
                      </li>
                    ))}
                    {historyEntries.length === 0 && <li className="bw-hint">No history entries found.</li>}
                  </ul>
                  <div className="bw-panel__title">Bookmarks</div>
                  <ul className="bw-history">
                    {bookmarks.map((item) => (
                      <li key={item.url} className="bw-history__row">
                        <button type="button" className="bw-history__open" onClick={() => void openTab(item.url)} title={item.url}>
                          <span className="bw-history__title">{item.title || originOf(item.url)}</span>
                          <span className="bw-hint">{item.url}</span>
                        </button>
                        <button type="button" className="bw-btn" onClick={() => setBookmarks((current) => current.filter((entry) => entry.url !== item.url))}>
                          Remove
                        </button>
                      </li>
                    ))}
                    {bookmarks.length === 0 && <li className="bw-hint">No bookmarks yet. Use the star button in the toolbar.</li>}
                  </ul>
                </div>
              )}

              {panelTab === 'accounts' && (
                <>
                  <div className="bw-panel__section">
                    <div className="bw-panel__title">Accounts and sessions</div>
                    <div className="bw-kv"><span>Current site</span><strong title={activeOrigin}>{originOf(activeTab?.url || '') || '—'}</strong></div>
                    <div className="bw-kv"><span>Profile</span><strong>{profileInfo?.profile || settings?.profile || 'default'}</strong></div>
                    <div className="bw-kv"><span>Active page</span><strong>{activeTab?.url ? 'loads in the embedded view' : 'none'}</strong></div>
                    <p className="bw-hint">
                      Sign-in forms work inside the embedded WebView2 view. Cookies and site sessions persist in the WebView2 profile directory.
                    </p>
                    {profileInfo?.profile_directory && (
                      <p className="bw-hint bw-mono bw-break">Profile data: {profileInfo.profile_directory}</p>
                    )}
                    <p className="bw-hint">
                      Popup sign-in (OAuth) opens as a Niblit tab instead of a popup window, so some providers may not finish. The site can still be used in its own tab after signing in.
                    </p>
                    <div className="bw-panel__row">
                      <button type="button" className="bw-btn" onClick={() => void hostAction('reload')}>Reload page</button>
                      <button
                        type="button"
                        className="bw-btn"
                        onClick={() => void clearProfileData()}
                      >
                        Sign out of all sites (clear profile data)
                      </button>
                    </div>
                    <p className="bw-hint">Clearing profile data closes browser views and removes the profile folder (cookies, cache, site storage).</p>
                  </div>

                  <div className="bw-panel__section">
                    <div className="bw-panel__title">Saved passwords</div>
                    <p className="bw-hint">
                      Passwords are encrypted with the OS secure store ({vaultProtector || 'Windows DPAPI'}). Only site, username and time are listed. A password is decrypted only when you press Fill.
                    </p>
                    <ul className="bw-vault">
                      {vaultEntries.map((entry) => (
                        <li key={entry.id} className="bw-vault__row">
                          <div>
                            <strong>{originOf(entry.origin)}</strong>
                            <span className="bw-hint"> · {entry.username} · {entry.protector || 'os store'}</span>
                          </div>
                          <div className="bw-panel__row">
                            <button type="button" className="bw-btn bw-btn--primary" onClick={() => void fillVaultEntry(entry)}>
                              Fill
                            </button>
                            <button type="button" className="bw-btn" onClick={() => void deleteVaultEntry(entry)}>Delete</button>
                          </div>
                        </li>
                      ))}
                      {vaultEntries.length === 0 && <li className="bw-hint">No saved logins yet.</li>}
                    </ul>
                    <div className="bw-vault__form">
                      <label className="bw-hint">Site address
                        <input
                          className="bw-input"
                          value={vaultSite}
                          onChange={(event) => setVaultSite(event.target.value)}
                          placeholder={activeOrigin || 'https://login.example.com'}
                        />
                      </label>
                      <label className="bw-hint">Username
                        <input className="bw-input" value={vaultUser} onChange={(event) => setVaultUser(event.target.value)} autoComplete="off" />
                      </label>
                      <label className="bw-hint">Password
                        <input
                          className="bw-input"
                          type="password"
                          value={vaultPass}
                          onChange={(event) => setVaultPass(event.target.value)}
                          autoComplete="new-password"
                        />
                      </label>
                      <div className="bw-panel__row">
                        <button type="button" className="bw-btn" onClick={() => setVaultSite(activeOrigin || vaultSite)}>
                          Use current site
                        </button>
                        <button type="button" className="bw-btn bw-btn--primary" onClick={() => void saveVaultEntry()}>
                          Save login
                        </button>
                      </div>
                      <p className="bw-hint">Saving is an explicit action. Passwords are never written in plaintext or logged. Filling never submits the form for you.</p>
                    </div>
                  </div>
                </>
              )}

              {panelTab === 'settings' && (
                <>
                  <div className="bw-panel__section">
                    <div className="bw-panel__title">Browser settings</div>
                    {settingsDraft && (
                      <div className="bw-settings">
                        <label className="bw-hint">Homepage
                          <input
                            className="bw-input"
                            value={settingsDraft.homepage}
                            onChange={(event) => setSettingsDraft({ ...settingsDraft, homepage: event.target.value })}
                          />
                        </label>
                        <label className="bw-hint">Search engine URL (query is appended)
                          <input
                            className="bw-input"
                            value={settingsDraft.search_engine}
                            onChange={(event) => setSettingsDraft({ ...settingsDraft, search_engine: event.target.value })}
                          />
                        </label>
                        <label className="bw-hint">Default zoom ({settingsDraft.default_zoom})
                          <input
                            type="range" min={0.5} max={2} step={0.1}
                            value={settingsDraft.default_zoom}
                            onChange={(event) => setSettingsDraft({ ...settingsDraft, default_zoom: Number(event.target.value) })}
                          />
                        </label>
                        <label className="bw-hint">WebView GPU mode
                          <select
                            className="bw-input"
                            value={settingsDraft.gpu_mode}
                            onChange={(event) => setSettingsDraft({ ...settingsDraft, gpu_mode: event.target.value as BrowserSettings['gpu_mode'] })}
                          >
                            <option value="default">Hardware acceleration (default)</option>
                            <option value="low_power">Low power GPU</option>
                            <option value="disabled">Software rendering (disable GPU)</option>
                          </select>
                        </label>
                        <p className="bw-hint">GPU mode applies to new views or after reopening the app.</p>
                        <label className="bw-toggle">
                          <input
                            type="checkbox"
                            checked={settingsDraft.adblock_enabled}
                            onChange={(event) => setSettingsDraft({ ...settingsDraft, adblock_enabled: event.target.checked })}
                          />
                          Block ads and trackers at the network layer
                        </label>
                        <label className="bw-toggle">
                          <input
                            type="checkbox"
                            checked={settingsDraft.downloads_enabled}
                            onChange={(event) => setSettingsDraft({ ...settingsDraft, downloads_enabled: event.target.checked })}
                          />
                          Allow downloads (default: refuse)
                        </label>
                        <label className="bw-toggle">
                          <input
                            type="checkbox"
                            checked={settingsDraft.save_passwords}
                            onChange={(event) => setSettingsDraft({ ...settingsDraft, save_passwords: event.target.checked })}
                          />
                          Saved passwords feature enabled
                        </label>
                        <label className="bw-toggle">
                          <input
                            type="checkbox"
                            checked={settingsDraft.send_do_not_track}
                            onChange={(event) => setSettingsDraft({ ...settingsDraft, send_do_not_track: event.target.checked })}
                          />
                          Send Do Not Track hint
                        </label>
                        <label className="bw-toggle">
                          <input
                            type="checkbox"
                            checked={settingsDraft.clear_on_exit}
                            onChange={(event) => setSettingsDraft({ ...settingsDraft, clear_on_exit: event.target.checked })}
                          />
                          Remember to clear profile data when done
                        </label>
                        <div className="bw-panel__row">
                          <button type="button" className="bw-btn bw-btn--primary" onClick={() => void saveSettings()}>Save settings</button>
                          <button type="button" className="bw-btn" onClick={() => setSettingsDraft(settings)}>Reset</button>
                        </div>
                        {settings && (
                          <div className="bw-kv"><span>Ad block allow list</span><strong title={settings.adblock_allowlist.join(', ')}>{settings.adblock_allowlist.length ? settings.adblock_allowlist.join(', ') : 'none'}</strong></div>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="bw-panel__section">
                    <div className="bw-panel__title">Ad blocking</div>
                    <div className="bw-kv"><span>Status</span><strong>{adblock?.enabled ? 'on' : 'off'}</strong></div>
                    <div className="bw-kv"><span>Blocked this session</span><strong>{adblock?.blocked ?? 0}</strong></div>
                    <div className="bw-kv"><span>Rules loaded</span><strong>{adblock?.rules ?? 0}</strong></div>
                    <div className="bw-panel__row">
                      <button type="button" className="bw-btn" disabled={!siteHost || adblockOnThisSite} onClick={() => void allowCurrentSite()}>
                        {adblockOnThisSite ? `Ads allowed on ${siteHost}` : `Allow ads on ${siteHost || 'this site'}`}
                      </button>
                      <button
                        type="button"
                        className="bw-btn"
                        onClick={() => {
                          void host?.resetAdblockCount().then(() => host?.adblockStats()).then((stats) => setAdblock(stats)).catch(() => undefined);
                        }}
                      >
                        Reset count
                      </button>
                    </div>
                    <p className="bw-hint">Blocked requests are stopped at the WebView2 network layer, not hidden with CSS.</p>
                  </div>

                  <div className="bw-panel__section">
                    <div className="bw-panel__title">Privacy and data</div>
                    {profileInfo && (
                      <>
                        <div className="bw-kv"><span>Profile</span><strong>{profileInfo.profile}</strong></div>
                        <p className="bw-hint bw-mono bw-break">{profileInfo.profile_directory}</p>
                      </>
                    )}
                    <p className="bw-hint">Cookies and site sessions are kept in the profile directory above. History, settings and vault metadata are kept by Core in the Niblit data directory.</p>
                    <div className="bw-panel__row">
                      <button type="button" className="bw-btn" onClick={() => void clearProfileData()}>Clear browsing data</button>
                      <button
                        type="button"
                        className="bw-btn"
                        onClick={() => void browserApi.clearHistory('', settings?.profile || '').then((r) => setNotice(`History cleared (${r.removed} entries).`)).catch((exc) => setError(friendlyError(exc)))}
                      >
                        Clear history
                      </button>
                    </div>
                    <p className="bw-hint">Clear browsing data closes the browser views and removes the profile folder (cookies, cache, storage). It also clears Core browser history for this profile.</p>
                  </div>
                </>
              )}
            </aside>
          </>
        )}
      </div>

      {fullscreen && host?.kind !== 'tauri' && (
        <button
          type="button"
          className="bw-fullscreen-exit"
          onClick={() => void applyFullscreen(false)}
          aria-label="Exit full screen"
          title="Exit full screen (Esc)"
        >
          Exit full screen (Esc)
        </button>
      )}

      {!fullscreen && (
      <footer className="bw-statusbar">
        <span>Browser: {host ? (host.kind === 'tauri' ? 'embedded WebView2' : 'development preview') : 'connecting'}</span>
        <span className="bw-statusbar__url">{activeTab?.url || 'about:blank'}</span>
        <span>{activeTab?.loading ? 'Loading…' : activeTab?.state === 'error' ? 'Navigation error' : 'Ready'}</span>
        <span>Session: {sessionId ? sessionId.slice(0, 18) : '—'}</span>
        <span>Tabs: {tabs.length}</span>
        <span>Blocked: {adblock?.blocked ?? 0}</span>
      </footer>
      )}
    </div>
  );

  // Keeps the existing "Save selection" handler wired to the memory proposal
  // path without changing its name in the panel.
  async function proveSelection() {
    await proposeSelection();
  }
}
