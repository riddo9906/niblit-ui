/**
 * Desktop browser host adapter.
 *
 * In the packaged Tauri application each tab is a real embedded WebView2 child
 * view managed by Rust (`src-tauri/src/browser.rs`). In a plain browser (Vite
 * dev server) there is no child-view API, so the workspace renders a sandboxed
 * iframe and says so — it never pretends the fallback is the packaged
 * renderer.
 */

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface InteractiveElement {
  tag: string;
  role?: string;
  type?: string;
  text: string;
  selector: string;
  href?: string;
}

export interface FlashContent {
  url: string;
  kind: string;
  title?: string;
}

export interface InspectionPayload {
  tab_id: string;
  request_id: string;
  url: string;
  title: string;
  ready_state: string;
  selected_text: string;
  main_text: string;
  links: Array<{ href: string; text: string }>;
  interactive?: InteractiveElement[];
  flash?: FlashContent[];
  metadata: Record<string, string>;
  scroll_x?: number;
  scroll_y?: number;
}

export interface PageLoadEvent {
  tab_id: string;
  url: string;
  event: string;
}

export interface HostSettings {
  profile?: string;
  adblock_enabled?: boolean;
  adblock_allowlist?: string[];
  downloads_enabled?: boolean;
  gpu_mode?: string;
  default_zoom?: number;
}

export interface AdblockStats {
  blocked: number;
  enabled: boolean;
  allowlist: string[];
  rules: number;
}

export interface ProfileInfo {
  profile: string;
  profile_directory: string;
  gpu_mode: string;
  downloads_enabled: boolean;
  note: string;
}

export interface ActionExecutionResult {
  request_id: string;
  ok: boolean;
  observation?: Record<string, unknown> | null;
  error?: string | null;
}

export interface FillResult {
  request_id: string;
  ok: boolean;
  observation?: Record<string, unknown> | null;
  error?: string | null;
}

export interface AdblockEvent {
  tab_id: string;
  url: string;
  count: number;
}

export interface FullscreenEvent {
  fullscreen: boolean;
}

export interface ScrollEvent {
  tab_id: string;
  x: number;
  y: number;
}

export interface ScreenshotResult {
  tab_id: string;
  request_id: string;
  path: string;
  error?: string;
}

export interface BrowserHost {
  kind: 'tauri' | 'web';
  create(tabId: string, url: string, bounds: Bounds): Promise<void>;
  setBounds(tabId: string, bounds: Bounds): Promise<void>;
  show(tabId: string): Promise<void>;
  hide(tabId: string): Promise<void>;
  close(tabId: string): Promise<void>;
  closeAll(): Promise<number>;
  navigate(tabId: string, url: string): Promise<void>;
  reload(tabId: string): Promise<void>;
  back(tabId: string): Promise<void>;
  forward(tabId: string): Promise<void>;
  stop(tabId: string): Promise<void>;
  zoom(tabId: string, scale: number): Promise<void>;
  inspect(tabId: string, requestId: string): Promise<void>;
  configure(settings: HostSettings): Promise<void>;
  adblockStats(): Promise<AdblockStats | null>;
  resetAdblockCount(): Promise<void>;
  profileInfo(): Promise<ProfileInfo | null>;
  clearData(): Promise<{ cleared: boolean; views_closed: number; profile_directory: string } | null>;
  executeAction(
    tabId: string,
    requestId: string,
    action: 'navigate' | 'click' | 'type' | 'scroll' | 'click_at' | 'key' | 'open_tab' | 'switch_tab',
    args: Record<string, unknown>,
    expectedUrl?: string,
  ): Promise<void>;
  fillCredentials(
    tabId: string,
    requestId: string,
    origin: string,
    username: string,
    password: string,
    submit: boolean,
  ): Promise<void>;
  openRuffle(tabId: string, swfUrl: string, bounds: Bounds): Promise<void>;
  closeRuffle(tabId: string): Promise<void>;
  setFullscreen(fullscreen: boolean): Promise<void>;
  loadState(): Promise<Record<string, unknown>>;
  saveState(state: Record<string, unknown>): Promise<void>;
  getScroll(tabId: string): Promise<void>;
  restoreScroll(tabId: string, url: string, x: number, y: number): Promise<void>;
  captureScreenshot(tabId: string, requestId: string): Promise<void>;
  onPageLoad(handler: (event: PageLoadEvent) => void): Promise<() => void>;
  onPopup(handler: (event: { tab_id: string; url: string }) => void): Promise<() => void>;
  onInspection(handler: (payload: InspectionPayload) => void): Promise<() => void>;
  onActionResult(handler: (result: ActionExecutionResult) => void): Promise<() => void>;
  onFillResult(handler: (result: FillResult) => void): Promise<() => void>;
  onAdblock(handler: (event: AdblockEvent) => void): Promise<() => void>;
  onFullscreen(handler: (event: FullscreenEvent) => void): Promise<() => void>;
  onScroll(handler: (event: ScrollEvent) => void): Promise<() => void>;
  onScreenshot(handler: (event: ScreenshotResult) => void): Promise<() => void>;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function tauriHost(): Promise<BrowserHost> {
  const [{ invoke }, { listen }] = await Promise.all([
    import('@tauri-apps/api/core'),
    import('@tauri-apps/api/event'),
  ]);
  const call = <T>(command: string, args: Record<string, unknown>) => invoke<T>(command, args);
  return {
    kind: 'tauri',
    create: (tabId, url, b) =>
      call('browser_create', { tabId, url, x: b.x, y: b.y, width: b.width, height: b.height }),
    setBounds: (tabId, b) =>
      call('browser_set_bounds', { tabId, x: b.x, y: b.y, width: b.width, height: b.height }),
    show: (tabId) => call('browser_show', { tabId }),
    hide: (tabId) => call('browser_hide', { tabId }),
    close: (tabId) => call('browser_close', { tabId }),
    closeAll: () => call<number>('browser_close_all', {}),
    navigate: (tabId, url) => call('browser_navigate', { tabId, url }),
    reload: (tabId) => call('browser_reload', { tabId }),
    back: (tabId) => call('browser_back', { tabId }),
    forward: (tabId) => call('browser_forward', { tabId }),
    stop: (tabId) => call('browser_stop', { tabId }),
    zoom: (tabId, scale) => call('browser_zoom', { tabId, scale }),
    inspect: (tabId, requestId) => call('browser_inspect', { tabId, requestId }),
    configure: async (settings) => {
      await call('browser_configure', { settings });
    },
    adblockStats: () => call<AdblockStats>('browser_adblock_stats', {}),
    resetAdblockCount: async () => {
      await call('browser_reset_adblock_count', {});
    },
    profileInfo: () => call<ProfileInfo>('browser_profile_info', {}),
    clearData: () =>
      call<{ cleared: boolean; views_closed: number; profile_directory: string }>('browser_clear_data', {}),
    executeAction: async (tabId, requestId, action, args, expectedUrl) => {
      await call('browser_execute_action', {
        tabId, requestId, action, arguments: args, expectedUrl: expectedUrl || null,
      });
    },
    fillCredentials: async (tabId, requestId, origin, username, password, submit) => {
      await call('browser_fill_credentials', {
        tabId, requestId, origin, username, password, submit,
      });
    },
    openRuffle: (tabId, swfUrl, b) =>
      call('browser_open_ruffle', { tabId, swfUrl, x: b.x, y: b.y, width: b.width, height: b.height }),
    closeRuffle: (tabId) => call('browser_close_ruffle', { tabId }),
    setFullscreen: (fullscreen) => call('browser_set_fullscreen', { fullscreen }),
    loadState: () => call<Record<string, unknown>>('browser_state_load', {}),
    saveState: (state) => call('browser_state_save', { state }),
    getScroll: (tabId) => call('browser_get_scroll', { tabId }),
    restoreScroll: (tabId, url, x, y) => call('browser_restore_scroll', { tabId, url, x, y }),
    captureScreenshot: (tabId, requestId) => call('browser_capture_screenshot', { tabId, requestId }),
    onPageLoad: async (handler) => {
      const unlisten = await listen<PageLoadEvent>('browser://page-load', (event) => handler(event.payload));
      return unlisten;
    },
    onPopup: async (handler) => {
      const unlisten = await listen<{ tab_id: string; url: string }>('browser://popup', (event) => handler(event.payload));
      return unlisten;
    },
    onInspection: async (handler) => {
      const unlisten = await listen<InspectionPayload>('browser://inspection', (event) => handler(event.payload));
      return unlisten;
    },
    onActionResult: async (handler) => {
      const unlisten = await listen<ActionExecutionResult>('browser://action-result', (event) => handler(event.payload));
      return unlisten;
    },
    onFillResult: async (handler) => {
      const unlisten = await listen<FillResult>('browser://fill-result', (event) => handler(event.payload));
      return unlisten;
    },
    onAdblock: async (handler) => {
      const unlisten = await listen<AdblockEvent>('browser://adblock', (event) => handler(event.payload));
      return unlisten;
    },
    onFullscreen: async (handler) => {
      const unlisten = await listen<FullscreenEvent>('browser://fullscreen', (event) => handler(event.payload));
      return unlisten;
    },
    onScroll: async (handler) => {
      const unlisten = await listen<ScrollEvent>('browser://scroll', (event) => handler(event.payload));
      return unlisten;
    },
    onScreenshot: async (handler) => {
      const unlisten = await listen<ScreenshotResult>('browser://screenshot', (event) => handler(event.payload));
      return unlisten;
    },
  };
}

function webHost(): BrowserHost {
  const unsupported = async () => {
    throw new Error('The embedded browser requires the packaged Niblit desktop runtime.');
  };
  return {
    kind: 'web',
    create: unsupported,
    setBounds: async () => undefined,
    show: async () => undefined,
    hide: async () => undefined,
    close: async () => undefined,
    closeAll: async () => 0,
    navigate: unsupported,
    reload: unsupported,
    back: unsupported,
    forward: unsupported,
    stop: unsupported,
    zoom: async () => undefined,
    inspect: unsupported,
    configure: async () => undefined,
    adblockStats: async () => null,
    resetAdblockCount: async () => undefined,
    profileInfo: async () => null,
    clearData: async () => null,
    executeAction: unsupported,
    fillCredentials: unsupported,
    openRuffle: unsupported,
    closeRuffle: async () => undefined,
    setFullscreen: async () => undefined,
    loadState: async () => ({}),
    saveState: async () => undefined,
    getScroll: async () => undefined,
    restoreScroll: async () => undefined,
    captureScreenshot: async () => undefined,
    onPageLoad: async () => () => undefined,
    onPopup: async () => () => undefined,
    onInspection: async () => () => undefined,
    onActionResult: async () => () => undefined,
    onFillResult: async () => () => undefined,
    onAdblock: async () => () => undefined,
    onFullscreen: async () => () => undefined,
    onScroll: async () => () => undefined,
    onScreenshot: async () => () => undefined,
  };
}

let hostPromise: Promise<BrowserHost> | null = null;

export function getBrowserHost(): Promise<BrowserHost> {
  if (!hostPromise) {
    hostPromise = isTauriRuntime() ? tauriHost() : Promise.resolve(webHost());
  }
  return hostPromise;
}
