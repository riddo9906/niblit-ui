/**
 * Desktop browser host adapter.
 *
 * In the packaged Tauri application each tab is a real embedded WebView2 child
 * view managed by Rust (`src-tauri/src/lib.rs`). In a plain browser (Vite dev
 * server) there is no child-view API, so the workspace renders a sandboxed
 * iframe and says so — it never pretends the fallback is the packaged
 * renderer.
 */

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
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
  metadata: Record<string, string>;
}

export interface PageLoadEvent {
  tab_id: string;
  url: string;
  event: string;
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
  onPageLoad(handler: (event: PageLoadEvent) => void): Promise<() => void>;
  onPopup(handler: (event: { tab_id: string; url: string }) => void): Promise<() => void>;
  onInspection(handler: (payload: InspectionPayload) => void): Promise<() => void>;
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
    onPageLoad: async () => () => undefined,
    onPopup: async () => () => undefined,
    onInspection: async () => () => undefined,
  };
}

let hostPromise: Promise<BrowserHost> | null = null;

export function getBrowserHost(): Promise<BrowserHost> {
  if (!hostPromise) {
    hostPromise = isTauriRuntime() ? tauriHost() : Promise.resolve(webHost());
  }
  return hostPromise;
}
