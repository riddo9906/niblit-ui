import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import { apiUrl } from '../config/api';

export interface MonitorInfo {
  index: number;
  left?: number;
  top?: number;
  bounds?: [number, number, number, number];
  width: number;
  height: number;
}

export type OverlayMode = 'docked' | 'pip' | 'fullscreen';

export interface OverlayRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface OverlayBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface OverlayState {
  active: boolean;
  mode?: OverlayMode | string;
  target_type?: 'monitor' | 'window' | 'stage' | string;
  resolved_target_type?: string;
  monitor?: number;
  hwnd?: number | null;
  thickness_px?: number;
  color_hex?: string;
  keep_live_viewport_anchored?: boolean;
  bounds?: OverlayBounds | null;
  resolved_bounds?: OverlayRect | null;
  live_endpoints?: string[];
  updated_at?: number | null;
  verified?: boolean;
}

export interface ViewportTransform {
  zoom: number;
  panX: number;
  panY: number;
  collapsed: boolean;
}

export type ChannelTransport = 'ws' | 'sse' | 'http-fallback';

export interface LiveChannelEvent {
  type: 'overlay.state' | 'stream.frame' | 'control.ack' | 'channel.status' | string;
  overlay_state?: OverlayState | null;
  stream?: {
    monitor?: number;
    fps?: number;
    frameWidth?: number;
    frameHeight?: number;
    bytes?: number;
    seq?: number;
  };
  control?: {
    action?: string;
    status?: string;
    requestId?: string;
  };
  transport?: ChannelTransport;
  timestamp?: number;
}

export function normalizeOverlayState(rawInput: unknown): OverlayState | null {
  const container =
    rawInput && typeof rawInput === 'object' && 'overlay_state' in rawInput
      ? (rawInput as { overlay_state?: unknown }).overlay_state
      : rawInput;
  if (!container || typeof container !== 'object') return null;
  const src = container as Record<string, unknown>;
  if (typeof src.active !== 'boolean') return null;
  const rawRect = (src.resolved_bounds ?? src.bounds) as Record<string, unknown> | undefined;
  let resolvedBounds: OverlayRect | null = null;
  if (rawRect && typeof rawRect === 'object') {
    if (
      typeof rawRect.x === 'number' &&
      typeof rawRect.y === 'number' &&
      typeof rawRect.w === 'number' &&
      typeof rawRect.h === 'number'
    ) {
      resolvedBounds = { x: rawRect.x, y: rawRect.y, w: rawRect.w, h: rawRect.h };
    } else if (
      typeof rawRect.left === 'number' &&
      typeof rawRect.top === 'number' &&
      typeof rawRect.width === 'number' &&
      typeof rawRect.height === 'number'
    ) {
      resolvedBounds = { x: rawRect.left, y: rawRect.top, w: rawRect.width, h: rawRect.height };
    }
  }
  const endpoints = Array.isArray(src.live_endpoints)
    ? src.live_endpoints.filter((ep): ep is string => typeof ep === 'string' && ep.trim().length > 0)
    : undefined;
  return {
    active: src.active,
    mode: typeof src.mode === 'string' ? src.mode : 'pip',
    target_type: typeof src.target_type === 'string' ? src.target_type : 'stage',
    resolved_target_type:
      typeof src.resolved_target_type === 'string'
        ? src.resolved_target_type
        : typeof src.target_type === 'string'
          ? src.target_type
          : 'stage',
    monitor: typeof src.monitor === 'number' ? src.monitor : 0,
    hwnd: typeof src.hwnd === 'number' || src.hwnd === null ? src.hwnd : null,
    thickness_px: typeof src.thickness_px === 'number' && src.thickness_px > 0 ? src.thickness_px : 3,
    color_hex: typeof src.color_hex === 'string' && src.color_hex.trim() ? src.color_hex.trim() : '#22d3ee',
    keep_live_viewport_anchored:
      typeof src.keep_live_viewport_anchored === 'boolean' ? src.keep_live_viewport_anchored : true,
    resolved_bounds: resolvedBounds,
    live_endpoints: endpoints,
    updated_at: typeof src.updated_at === 'number' || src.updated_at === null ? src.updated_at : null,
    verified: typeof src.verified === 'boolean' ? src.verified : false,
  };
}

async function setWindowAlwaysOnTop(enabled: boolean): Promise<boolean> {
  try {
    const { getCurrentWindow } = await import('@tauri-apps/api/window');
    await getCurrentWindow().setAlwaysOnTop(enabled);
    return true;
  } catch {
    return false;
  }
}

export interface LiveDesktopContextValue {
  live: boolean;
  setLive: Dispatch<SetStateAction<boolean>>;
  keepInFront: boolean;
  setKeepInFront: Dispatch<SetStateAction<boolean>>;
  stayOnFeed: boolean;
  setStayOnFeed: Dispatch<SetStateAction<boolean>>;
  borderOverlay: boolean;
  setBorderOverlay: Dispatch<SetStateAction<boolean>>;
  directKeys: boolean;
  setDirectKeys: Dispatch<SetStateAction<boolean>>;
  overlayMode: OverlayMode;
  setOverlayMode: Dispatch<SetStateAction<OverlayMode>>;
  overlayState: OverlayState | null;
  showPanel: boolean;
  setShowPanel: Dispatch<SetStateAction<boolean>>;
  monitors: MonitorInfo[];
  monitor: number;
  setMonitor: Dispatch<SetStateAction<number>>;
  fps: number;
  setFps: Dispatch<SetStateAction<number>>;
  action: string;
  setAction: Dispatch<SetStateAction<string>>;
  textInput: string;
  setTextInput: Dispatch<SetStateAction<string>>;
  status: string;
  setStatus: Dispatch<SetStateAction<string>>;
  streamNonce: number;
  streamUrl: string;
  toggleLive: () => void;
  refreshStream: (reason?: string) => void;
  syncOverlayState: () => Promise<void>;
  setRemoteOverlay: (patch: {
    monitor?: number;
    hwnd?: number | null;
    thickness_px?: number;
    color_hex?: string;
    active?: boolean;
    keep_live_viewport_anchored?: boolean;
    clear?: boolean;
  }) => Promise<void>;
  channelTransport: ChannelTransport;
  channelConnected: boolean;
  lastChannelEvent: LiveChannelEvent | null;
  viewportTransform: ViewportTransform;
  setViewportZoom: (zoom: number, anchorClientX?: number, anchorClientY?: number, stageRect?: DOMRect | null) => void;
  setViewportPan: (panX: number, panY: number) => void;
  resetViewportTransform: () => void;
  toggleViewportCollapsed: () => void;
  sendControl: (act: string, params?: Record<string, unknown>, focusTarget?: HTMLElement | null) => Promise<void>;
  mapClientToScreen: (
    clientX: number,
    clientY: number,
    imgElement: HTMLImageElement | null,
    transformOverride?: ViewportTransform,
  ) => { x: number; y: number } | null;
}

const DEFAULT_MONITORS: MonitorInfo[] = [{ index: 0, left: 0, top: 0, width: 1920, height: 1080 }];
const DEFAULT_VIEWPORT_TRANSFORM: ViewportTransform = {
  zoom: 1,
  panX: 0,
  panY: 0,
  collapsed: false,
};

function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.max(1, Math.min(4, Number(zoom.toFixed(2))));
}

function clampPan(val: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(-0.5, Math.min(0.5, Number(val.toFixed(4))));
}

function buildLiveSocketUrl(monitor: number, fps: number): string | null {
  if (typeof window === 'undefined' || !window.location) return null;
  const base = apiUrl(`/api/ndc/live/stream?monitor=${monitor}&fps=${fps}&transport=ws`);
  if (/^wss?:\/\//i.test(base)) return base;
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  if (base.startsWith('/')) {
    return `${proto}//${window.location.host}${base}`;
  }
  try {
    const parsed = new URL(base, window.location.origin);
    parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return parsed.toString();
  } catch {
    return null;
  }
}

const LiveDesktopContext = createContext<LiveDesktopContextValue | null>(null);

export function LiveDesktopProvider({ children }: { children: ReactNode }) {
  const [live, setLive] = useState(false);
  const [keepInFront, setKeepInFront] = useState(true);
  const [stayOnFeed, setStayOnFeed] = useState(true);
  const [borderOverlay, setBorderOverlay] = useState(true);
  const [directKeys, setDirectKeys] = useState(true);
  const [overlayMode, setOverlayMode] = useState<OverlayMode>('pip');
  const [overlayState, setOverlayState] = useState<OverlayState | null>(null);
  const [channelTransport, setChannelTransport] = useState<ChannelTransport>('http-fallback');
  const [channelConnected, setChannelConnected] = useState(false);
  const [lastChannelEvent, setLastChannelEvent] = useState<LiveChannelEvent | null>(null);
  const [viewportTransform, setViewportTransform] = useState<ViewportTransform>(DEFAULT_VIEWPORT_TRANSFORM);
  const [showPanel, setShowPanel] = useState(false);
  const [monitors, setMonitors] = useState<MonitorInfo[]>(DEFAULT_MONITORS);
  const [monitor, setMonitor] = useState(0);
  const [fps, setFps] = useState(6);
  const [action, setAction] = useState('touch.auto');
  const [textInput, setTextInput] = useState('');
  const [status, setStatus] = useState('Tap "Start Live" to stream your desktop.');
  const [streamNonce, setStreamNonce] = useState(0);
  const liveRef = useRef(live);
  const keepInFrontRef = useRef(keepInFront);
  const stayOnFeedRef = useRef(stayOnFeed);
  const monitorRef = useRef(monitor);
  const fpsRef = useRef(fps);
  const viewportTransformRef = useRef(viewportTransform);
  const socketRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const reconnectAttemptsRef = useRef(0);

  useEffect(() => {
    liveRef.current = live;
    keepInFrontRef.current = keepInFront;
    stayOnFeedRef.current = stayOnFeed;
    monitorRef.current = monitor;
    fpsRef.current = fps;
    viewportTransformRef.current = viewportTransform;
  }, [live, keepInFront, stayOnFeed, monitor, fps, viewportTransform]);

  useEffect(() => {
    fetch(apiUrl('/api/ndc/live/state'))
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        const list = data?.displays?.monitors;
        if (Array.isArray(list) && list.length) setMonitors(list);
        const lvl = data?.state?.status?.permissions?.level;
        if (lvl !== undefined) setStatus(`Connected · Permission Level ${lvl}`);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    void setWindowAlwaysOnTop(live && keepInFront);
    return () => {
      void setWindowAlwaysOnTop(false);
    };
  }, [live, keepInFront]);

  const toggleLive = useCallback(() => {
    setLive((prev) => {
      if (!prev) setStreamNonce(Date.now());
      return !prev;
    });
  }, []);

  const refreshStream = useCallback((reason = 'Updated') => {
    setStreamNonce(Date.now());
    if (liveRef.current) {
      setStatus(`Live stream refreshed (${reason})`);
    }
  }, []);

  const syncOverlayState = useCallback(async () => {
    try {
      const r = await fetch(apiUrl('/api/ndc/live/overlay'));
      const data = r.ok ? await r.json().catch(() => null) : null;
      const nextOverlay = normalizeOverlayState(data);
      if (nextOverlay) {
        setOverlayState((prev) => {
          if (nextOverlay.keep_live_viewport_anchored === false && prev) {
            return {
              ...nextOverlay,
              keep_live_viewport_anchored: true,
              resolved_bounds: prev.resolved_bounds ?? nextOverlay.resolved_bounds,
            };
          }
          return nextOverlay;
        });
      }
    } catch {
      // Keep current overlay state on transient errors.
    }
  }, []);

  const setRemoteOverlay = useCallback(
    async (patch: {
      monitor?: number;
      hwnd?: number | null;
      thickness_px?: number;
      color_hex?: string;
      active?: boolean;
      keep_live_viewport_anchored?: boolean;
      clear?: boolean;
    }) => {
      const rpcAction = patch.clear ? 'overlay.clear' : 'overlay.set_border';
      const rpcParams = patch.clear
        ? {}
        : {
            monitor: patch.monitor ?? monitorRef.current,
            ...(patch.hwnd !== undefined ? { hwnd: patch.hwnd } : {}),
            thickness_px: patch.thickness_px ?? 4,
            color_hex: patch.color_hex ?? '#22d3ee',
            active: patch.active ?? true,
            keep_live_viewport_anchored: patch.keep_live_viewport_anchored ?? true,
          };

      const sock = socketRef.current;
      if (sock && typeof sock.readyState === 'number' && sock.readyState === 1 && typeof sock.send === 'function') {
        try {
          sock.send(JSON.stringify({ type: 'rpc.call', action: rpcAction, params: rpcParams }));
        } catch {
          // Fall through to HTTP RPC endpoint.
        }
      }

      try {
        const r = await fetch(apiUrl('/api/ndc/live/overlay'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: rpcAction, params: rpcParams, ...rpcParams }),
        });
        const data = r.ok ? await r.json().catch(() => null) : null;
        const nextOverlay = normalizeOverlayState(data);
        if (nextOverlay) {
          setOverlayState(nextOverlay);
        } else {
          await syncOverlayState();
        }
        setStatus(`Overlay RPC ${rpcAction} synced`);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : 'Overlay RPC failed');
      }
    },
    [syncOverlayState],
  );

  const setViewportZoom = useCallback(
    (nextZoom: number, anchorClientX?: number, anchorClientY?: number, stageRect?: DOMRect | null) => {
      const clamped = clampZoom(nextZoom);
      setViewportTransform((prev) => {
        if (clamped <= 1) {
          return { ...prev, zoom: 1, panX: 0, panY: 0 };
        }
        let nextPanX = prev.panX;
        let nextPanY = prev.panY;
        if (
          typeof anchorClientX === 'number' &&
          typeof anchorClientY === 'number' &&
          stageRect &&
          stageRect.width > 0 &&
          stageRect.height > 0 &&
          prev.zoom !== clamped
        ) {
          const normX = (anchorClientX - stageRect.left) / stageRect.width - 0.5;
          const normY = (anchorClientY - stageRect.top) / stageRect.height - 0.5;
          const ratio = 1 - clamped / prev.zoom;
          nextPanX = clampPan(prev.panX + normX * ratio);
          nextPanY = clampPan(prev.panY + normY * ratio);
        }
        return { ...prev, zoom: clamped, panX: nextPanX, panY: nextPanY };
      });
    },
    [],
  );

  const setViewportPan = useCallback((panX: number, panY: number) => {
    setViewportTransform((prev) => {
      if (prev.zoom <= 1) return { ...prev, panX: 0, panY: 0 };
      return { ...prev, panX: clampPan(panX), panY: clampPan(panY) };
    });
  }, []);

  const resetViewportTransform = useCallback(() => {
    setViewportTransform((prev) => ({ ...prev, zoom: 1, panX: 0, panY: 0 }));
  }, []);

  const toggleViewportCollapsed = useCallback(() => {
    setViewportTransform((prev) => ({ ...prev, collapsed: !prev.collapsed }));
  }, []);

  useEffect(() => {
    if (!live) {
      if (reconnectTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (socketRef.current) {
        try {
          socketRef.current.close();
        } catch {
          // Ignore close errors.
        }
        socketRef.current = null;
      }
      setChannelConnected(false);
      setChannelTransport('http-fallback');
      return;
    }

    let cancelled = false;
    const WebSocketCtor = typeof WebSocket === 'function' ? WebSocket : null;
    const wsUrl = WebSocketCtor ? buildLiveSocketUrl(monitor, fps) : null;

    const connectSocket = () => {
      if (cancelled || !WebSocketCtor || !wsUrl) {
        setChannelConnected(false);
        setChannelTransport('http-fallback');
        return;
      }
      try {
        const ws = new WebSocketCtor(wsUrl);
        socketRef.current = ws;
        ws.onopen = () => {
          if (cancelled) return;
          reconnectAttemptsRef.current = 0;
          setChannelConnected(true);
          setChannelTransport('ws');
          setLastChannelEvent({
            type: 'channel.status',
            transport: 'ws',
            timestamp: Date.now(),
          });
          try {
            ws.send(JSON.stringify({ type: 'rpc.call', action: 'overlay.state', params: {} }));
          } catch {
            // Ignore send failure during open handshake.
          }
        };
        ws.onmessage = (evt) => {
          if (cancelled || typeof evt.data !== 'string') return;
          try {
            const msg = JSON.parse(evt.data) as LiveChannelEvent;
            setLastChannelEvent({ ...msg, transport: 'ws', timestamp: Date.now() });
            const normalized = normalizeOverlayState(msg.overlay_state ?? msg);
            if (normalized) {
              setOverlayState((prev) => {
                if (normalized.keep_live_viewport_anchored === false && prev) {
                  return {
                    ...normalized,
                    keep_live_viewport_anchored: true,
                    resolved_bounds: prev.resolved_bounds ?? normalized.resolved_bounds,
                  };
                }
                return normalized;
              });
            }
          } catch {
            // Ignore non-JSON channel messages.
          }
        };
        ws.onclose = () => {
          if (cancelled) return;
          setChannelConnected(false);
          setChannelTransport('http-fallback');
          socketRef.current = null;
          const attempt = reconnectAttemptsRef.current + 1;
          reconnectAttemptsRef.current = attempt;
          const delayMs = Math.min(8000, 400 * 2 ** Math.min(attempt - 1, 4));
          if (typeof window !== 'undefined') {
            reconnectTimerRef.current = window.setTimeout(connectSocket, delayMs);
          }
        };
        ws.onerror = () => {
          if (cancelled) return;
          setChannelConnected(false);
          setChannelTransport('http-fallback');
        };
      } catch {
        setChannelConnected(false);
        setChannelTransport('http-fallback');
      }
    };

    connectSocket();
    return () => {
      cancelled = true;
      if (reconnectTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      if (socketRef.current) {
        try {
          socketRef.current.close();
        } catch {
          // Ignore close errors.
        }
        socketRef.current = null;
      }
    };
  }, [live, monitor, fps]);

  useEffect(() => {
    void syncOverlayState();
  }, [syncOverlayState]);

  useEffect(() => {
    if (!live) return;
    setStreamNonce(Date.now());
    void syncOverlayState();
  }, [live, monitor, fps, syncOverlayState]);

  const sendControl = useCallback(
    async (act: string, params: Record<string, unknown> = {}, focusTarget?: HTMLElement | null) => {
      const sock = socketRef.current;
      if (sock && typeof sock.readyState === 'number' && sock.readyState === 1 && typeof sock.send === 'function') {
        try {
          sock.send(JSON.stringify({ type: 'control', action: act, params }));
        } catch {
          // Fall back to HTTP control endpoint.
        }
      }
      try {
        const r = await fetch(apiUrl('/api/ndc/live/control'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: act, params }),
        });
        const data = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(data?.detail || `HTTP ${r.status}`);
        setLastChannelEvent({
          type: 'control.ack',
          control: { action: act, status: typeof data?.status === 'string' ? data.status : 'ok' },
          transport: sock && sock.readyState === 1 ? 'ws' : 'http-fallback',
          timestamp: Date.now(),
        });
        if (stayOnFeedRef.current && keepInFrontRef.current && liveRef.current) {
          void setWindowAlwaysOnTop(true);
          focusTarget?.focus({ preventScroll: true });
        }
        setStatus(`Sent ${act} (${data?.status || 'ok'})`);
      } catch (err) {
        setStatus(err instanceof Error ? err.message : 'Control failed');
      }
    },
    [],
  );

  const mapClientToScreen = useCallback(
    (
      clientX: number,
      clientY: number,
      img: HTMLImageElement | null,
      transformOverride?: ViewportTransform,
    ): { x: number; y: number } | null => {
      if (!img) return null;
      const rect = img.getBoundingClientRect();
      if (!rect.width || !rect.height) return null;
      const natW = img.naturalWidth || rect.width;
      const natH = img.naturalHeight || rect.height;
      const scale = Math.min(rect.width / natW, rect.height / natH);
      const drawW = natW * scale;
      const drawH = natH * scale;
      const offX = (rect.width - drawW) / 2;
      const offY = (rect.height - drawH) / 2;
      const activeTransform = transformOverride ?? viewportTransformRef.current;
      const zoom = activeTransform.zoom > 1 ? activeTransform.zoom : 1;
      const panX = zoom > 1 ? activeTransform.panX : 0;
      const panY = zoom > 1 ? activeTransform.panY : 0;
      const localX = (clientX - rect.left - offX) / drawW;
      const localY = (clientY - rect.top - offY) / drawH;
      const rx = Math.max(0, Math.min(1, (localX - 0.5) / zoom + 0.5 - panX));
      const ry = Math.max(0, Math.min(1, (localY - 0.5) / zoom + 0.5 - panY));
      const mon = monitors.find((m) => m.index === monitor) || monitors[0];
      const monLeft = typeof mon?.left === 'number' ? mon.left : (Array.isArray(mon?.bounds) ? mon.bounds[0] : 0);
      const monTop = typeof mon?.top === 'number' ? mon.top : (Array.isArray(mon?.bounds) ? mon.bounds[1] : 0);
      const monWidth = typeof mon?.width === 'number' && mon.width > 0 ? mon.width : 1920;
      const monHeight = typeof mon?.height === 'number' && mon.height > 0 ? mon.height : 1080;
      const x = Math.round(monLeft + rx * monWidth);
      const y = Math.round(monTop + ry * monHeight);
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
      return { x, y };
    },
    [monitors, monitor],
  );

  const streamUrl = live
    ? apiUrl(`/api/ndc/live/stream?monitor=${monitor}&fps=${fps}&max_width=1280&quality=65&_t=${streamNonce}`)
    : '';

  const value = useMemo<LiveDesktopContextValue>(
    () => ({
      live,
      setLive,
      keepInFront,
      setKeepInFront,
      stayOnFeed,
      setStayOnFeed,
      borderOverlay,
      setBorderOverlay,
      directKeys,
      setDirectKeys,
      overlayMode,
      setOverlayMode,
      overlayState,
      showPanel,
      setShowPanel,
      monitors,
      monitor,
      setMonitor,
      fps,
      setFps,
      action,
      setAction,
      textInput,
      setTextInput,
      status,
      setStatus,
      streamNonce,
      streamUrl,
      toggleLive,
      refreshStream,
      syncOverlayState,
      setRemoteOverlay,
      channelTransport,
      channelConnected,
      lastChannelEvent,
      viewportTransform,
      setViewportZoom,
      setViewportPan,
      resetViewportTransform,
      toggleViewportCollapsed,
      sendControl,
      mapClientToScreen,
    }),
    [
      live,
      keepInFront,
      stayOnFeed,
      borderOverlay,
      directKeys,
      overlayMode,
      overlayState,
      channelTransport,
      channelConnected,
      lastChannelEvent,
      viewportTransform,
      setViewportZoom,
      setViewportPan,
      resetViewportTransform,
      toggleViewportCollapsed,
      showPanel,
      monitors,
      monitor,
      fps,
      action,
      textInput,
      status,
      streamNonce,
      streamUrl,
      toggleLive,
      refreshStream,
      syncOverlayState,
      setRemoteOverlay,
      sendControl,
      mapClientToScreen,
    ],
  );

  return <LiveDesktopContext.Provider value={value}>{children}</LiveDesktopContext.Provider>;
}

export function useLiveDesktop() {
  const ctx = useContext(LiveDesktopContext);
  if (!ctx) {
    throw new Error('useLiveDesktop must be used within a LiveDesktopProvider');
  }
  return ctx;
}
