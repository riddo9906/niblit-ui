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
  /** The desktop app sends a dict of {frame, stream}; a list is accepted too. */
  live_endpoints?: string[] | Record<string, string> | null;
  updated_at?: number | null;
  verified?: boolean;
}

export interface ViewportTransform {
  zoom: number;
  panX: number;
  panY: number;
  collapsed: boolean;
}

export type ChannelTransport = 'mjpeg' | 'http-fallback';

/** The live view has one channel: the app's MJPEG stream, carried by Core. */
export const LIVE_STREAM_TRANSPORT: ChannelTransport = 'mjpeg';
/** Heartbeat period while live. Core ends the lease after 5 s of silence. */
export const LEASE_HEARTBEAT_MS = 2000;
/** Live stream size that the capture host holds at 60 FPS with headroom. */
export const LIVE_STREAM_MAX_WIDTH = 960;
export const LIVE_STREAM_QUALITY = 40;
export const LIVE_STREAM_FPS_DEFAULT = 60;
export const LIVE_FPS_CHOICES = [60, 30, 15] as const;
export const STREAM_RETRY_BASE_MS = 1000;
export const STREAM_RETRY_MAX_MS = 15000;
export const STREAM_RETRY_MAX_DELAY_MS = 30000;

export interface StreamFailure {
  code: string;
  message: string;
  status: number | null;
  retryable: boolean;
  retryAfterMs: number | null;
}

export function nextStreamRetryDelay(attempt: number, retryAfterMs: number | null = null): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  const backoff = Math.min(
    STREAM_RETRY_MAX_MS,
    STREAM_RETRY_BASE_MS * 2 ** Math.min(safeAttempt, 6),
  );
  const serverWait =
    retryAfterMs && Number.isFinite(retryAfterMs) && retryAfterMs > 0
      ? Math.min(retryAfterMs, STREAM_RETRY_MAX_DELAY_MS)
      : 0;
  return Math.max(backoff, serverWait);
}

function parseRetryAfter(value: string | null): number | null {
  if (!value) return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds > 0) return Math.round(seconds * 1000);
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return null;
}

/** Map a stream response/network failure to one clear, non-retrying message. */
export function classifyStreamFailure(
  status: number | null,
  payload: unknown,
  retryAfterHeader?: string | null,
): StreamFailure {
  const record =
    payload && typeof payload === 'object' ? (payload as Record<string, unknown>) : {};
  const nestedError =
    record.error && typeof record.error === 'object'
      ? (record.error as Record<string, unknown>)
      : null;
  const detail =
    record.detail && typeof record.detail === 'object'
      ? (record.detail as Record<string, unknown>)
      : null;
  const code =
    (typeof nestedError?.code === 'string' && nestedError.code) ||
    (typeof record.code === 'string' && record.code) ||
    (typeof detail?.code === 'string' && detail.code) ||
    (status === null ? 'stream_unreachable' : `http_${status}`);
  const retryAfterMs = parseRetryAfter(retryAfterHeader ?? null);
  if (status === 429 || code === 'live_view_busy') {
    return {
      code,
      status: status ?? 429,
      retryable: true,
      retryAfterMs,
      message: 'The single live view is busy. Waiting before trying again.',
    };
  }
  if (status === 401) {
    return {
      code,
      status,
      retryable: false,
      retryAfterMs: null,
      message:
        'Core did not authorize the live desktop view (HTTP 401). Check your Niblit sign-in, then press Retry.',
    };
  }
  if (status === 403) {
    return {
      code,
      status,
      retryable: false,
      retryAfterMs: null,
      message:
        'Core refused the live desktop view (HTTP 403). Check local access and security settings, then press Retry.',
    };
  }
  if (status === 503) {
    return {
      code,
      status,
      retryable: false,
      retryAfterMs: null,
      message:
        'Core or Desktop Commander is not ready for the live view (HTTP 503). Check the services, then press Retry.',
    };
  }
  if (status === null) {
    return {
      code,
      status: null,
      retryable: true,
      retryAfterMs: null,
      message: 'Live desktop stream is not reachable. Retrying with backoff.',
    };
  }
  return {
    code,
    status,
    retryable: false,
    retryAfterMs: null,
    message: `Live desktop view stopped (HTTP ${status}). Press Retry to reconnect.`,
  };
}

export interface ControlRefusal {
  action: string;
  code: string;
  message: string;
}

export interface ControlOutcome {
  accepted: boolean;
  code?: string;
  verified?: boolean;
}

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

function normalizeRect(raw: unknown): OverlayRect | null {
  if (!raw || typeof raw !== 'object') return null;
  const rect = raw as Record<string, unknown>;
  if (
    typeof rect.x === 'number' &&
    typeof rect.y === 'number' &&
    typeof rect.w === 'number' &&
    typeof rect.h === 'number'
  ) {
    return { x: rect.x, y: rect.y, w: rect.w, h: rect.h };
  }
  if (
    typeof rect.left === 'number' &&
    typeof rect.top === 'number' &&
    typeof rect.width === 'number' &&
    typeof rect.height === 'number'
  ) {
    return { x: rect.left, y: rect.top, w: rect.width, h: rect.height };
  }
  return null;
}

export function normalizeOverlayState(rawInput: unknown): OverlayState | null {
  const container =
    rawInput && typeof rawInput === 'object' && 'overlay_state' in rawInput
      ? (rawInput as { overlay_state?: unknown }).overlay_state
      : rawInput;
  if (!container || typeof container !== 'object') return null;
  const src = container as Record<string, unknown>;
  if (typeof src.active !== 'boolean') return null;
  // This is a carrier. A field the app did not send stays undefined. Filling a
  // default here would show a value the desktop app never held.
  const endpoints = Array.isArray(src.live_endpoints)
    ? src.live_endpoints.filter((ep): ep is string => typeof ep === 'string' && ep.trim().length > 0)
    : src.live_endpoints && typeof src.live_endpoints === 'object'
      ? Object.fromEntries(
          Object.entries(src.live_endpoints as Record<string, unknown>).filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === 'string' && entry[1].trim().length > 0,
          ),
        )
      : undefined;
  return {
    active: src.active,
    mode: typeof src.mode === 'string' && src.mode.trim() ? src.mode : undefined,
    target_type: typeof src.target_type === 'string' && src.target_type.trim() ? src.target_type : undefined,
    resolved_target_type:
      typeof src.resolved_target_type === 'string' && src.resolved_target_type.trim()
        ? src.resolved_target_type
        : undefined,
    monitor: typeof src.monitor === 'number' ? src.monitor : undefined,
    hwnd: typeof src.hwnd === 'number' || src.hwnd === null ? src.hwnd : undefined,
    thickness_px:
      typeof src.thickness_px === 'number' && src.thickness_px > 0 ? src.thickness_px : undefined,
    color_hex:
      typeof src.color_hex === 'string' && src.color_hex.trim() ? src.color_hex.trim() : undefined,
    keep_live_viewport_anchored:
      typeof src.keep_live_viewport_anchored === 'boolean' ? src.keep_live_viewport_anchored : undefined,
    bounds: (src.bounds as OverlayBounds | null | undefined) ?? null,
    // The app emits both. Older payloads emit only bounds, which is still the
    // app's own rect, so it is carried rather than invented.
    resolved_bounds: normalizeRect(src.resolved_bounds) ?? normalizeRect(src.bounds),
    live_endpoints: endpoints,
    updated_at: typeof src.updated_at === 'number' || src.updated_at === null ? src.updated_at : undefined,
    verified: typeof src.verified === 'boolean' ? src.verified : undefined,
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
  /** Last refusal from a control call, with its code. Null after a success. */
  controlRefusal: ControlRefusal | null;
  /** Single stream failure shown with one Retry action. Null when streaming. */
  streamFailure: StreamFailure | null;
  toggleLive: () => void;
  refreshStream: (reason?: string) => void;
  /** Retry the live stream now and clear the error banner. */
  retryStream: () => void;
  /** Called when the <img> stream loads; clears any old failure and backoff. */
  noteStreamLoaded: () => void;
  /** Ask the stream route why it refused, apply backoff, and avoid hammering. */
  reportStreamRefusal: () => Promise<void>;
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
  /** The control lease this page holds while live. Null when it holds none. */
  leaseId: string | null;
  viewportTransform: ViewportTransform;
  setViewportZoom: (zoom: number, anchorClientX?: number, anchorClientY?: number, stageRect?: DOMRect | null) => void;
  setViewportPan: (panX: number, panY: number) => void;
  resetViewportTransform: () => void;
  toggleViewportCollapsed: () => void;
  sendControl: (
    act: string,
    params?: Record<string, unknown>,
    focusTarget?: HTMLElement | null,
  ) => Promise<ControlOutcome>;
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

function liveHolderId(): string {
  const key = 'niblit.live.holder';
  if (typeof window === 'undefined') return 'ui-anonymous';
  try {
    const existing = window.localStorage.getItem(key);
    if (existing && existing.trim()) return existing.trim();
    const created =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? crypto.randomUUID()
        : `holder-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    window.localStorage.setItem(key, created);
    return created;
  } catch {
    return 'ui-anonymous';
  }
}

const LiveDesktopContext = createContext<LiveDesktopContextValue | null>(null);

export function LiveDesktopProvider({ children }: { children: ReactNode }) {
  const [live, setLive] = useState(false);
  // Defaults let the user minimize Niblit and work in other apps while the
  // view stays live. Both toggles are opt-in.
  const [keepInFront, setKeepInFront] = useState(false);
  const [stayOnFeed, setStayOnFeed] = useState(false);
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
  const [fps, setFps] = useState(60);
  const [action, setAction] = useState('touch.auto');
  const [textInput, setTextInput] = useState('');
  const [status, setStatus] = useState('Tap "Start Live" to stream your desktop.');
  const [controlRefusal, setControlRefusal] = useState<ControlRefusal | null>(null);
  const [streamFailure, setStreamFailure] = useState<StreamFailure | null>(null);
  const [streamNonce, setStreamNonce] = useState(0);
  const streamFailureRef = useRef<StreamFailure | null>(null);
  const streamRetryAttemptRef = useRef(0);
  const streamRetryTimerRef = useRef<number | null>(null);
  const liveRef = useRef(live);
  const stayOnFeedRef = useRef(stayOnFeed);
  const monitorRef = useRef(monitor);
  const fpsRef = useRef(fps);
  const viewportTransformRef = useRef(viewportTransform);
  // The lease is what lets input reach the desktop. The UI takes it while it is
  // live, beats every 2 s, and gives it back when it stops. A tap no longer
  // dies waiting for someone to grant it by hand.
  const leaseRef = useRef<{ lease_id: string; holder_id: string; session_label: string } | null>(null);
  const holderIdRef = useRef<string>(liveHolderId());
  const sessionLabelRef = useRef<string>(`ui-${Date.now().toString(36)}`);
  const [leaseId, setLeaseId] = useState<string | null>(null);

  useEffect(() => {
    liveRef.current = live;
    stayOnFeedRef.current = stayOnFeed;
    monitorRef.current = monitor;
    fpsRef.current = fps;
    viewportTransformRef.current = viewportTransform;
  }, [live, stayOnFeed, monitor, fps, viewportTransform]);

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

  const clearStreamRetryTimer = useCallback(() => {
    if (typeof window !== 'undefined' && streamRetryTimerRef.current !== null) {
      window.clearTimeout(streamRetryTimerRef.current);
    }
    streamRetryTimerRef.current = null;
  }, []);

  const clearStreamFailure = useCallback(() => {
    clearStreamRetryTimer();
    streamFailureRef.current = null;
    streamRetryAttemptRef.current = 0;
    setStreamFailure(null);
  }, [clearStreamRetryTimer]);

  const scheduleStreamRetry = useCallback(
    (delayMs: number) => {
      if (typeof window === 'undefined' || !liveRef.current) return;
      clearStreamRetryTimer();
      streamRetryTimerRef.current = window.setTimeout(() => {
        streamRetryTimerRef.current = null;
        if (!liveRef.current) return;
        setStreamNonce(Date.now());
      }, delayMs);
    },
    [clearStreamRetryTimer],
  );

  const toggleLive = useCallback(() => {
    const next = !liveRef.current;
    if (next) {
      clearStreamFailure();
      setStreamNonce(Date.now());
    }
    setLive(next);
  }, [clearStreamFailure]);

  const refreshStream = useCallback(
    (reason = 'Updated') => {
      clearStreamFailure();
      setStreamNonce(Date.now());
      if (liveRef.current) {
        setStatus(`Live stream refreshed (${reason})`);
      }
    },
    [clearStreamFailure],
  );

  const retryStream = useCallback(() => {
    clearStreamFailure();
    setStreamNonce(Date.now());
    if (liveRef.current) {
      setStatus('Retrying live desktop stream…');
    }
  }, [clearStreamFailure]);

  const noteStreamLoaded = useCallback(() => {
    const hadFailure = streamFailureRef.current !== null;
    clearStreamFailure();
    if (hadFailure && liveRef.current) {
      setStatus('Live desktop stream connected');
    }
  }, [clearStreamFailure]);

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

      const lease = leaseRef.current;
      try {
        const r = await fetch(apiUrl('/api/ndc/live/overlay'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          // The proxy body is strict: action and params only. Spreading the
          // params at the top level is a guaranteed 422.
          body: JSON.stringify({
            action: rpcAction,
            params: rpcParams,
            ...(lease
              ? { lease_id: lease.lease_id, holder_id: lease.holder_id, session_label: lease.session_label }
              : {}),
          }),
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

  const leaseBody = useCallback(
    (operation: string, extra: Record<string, unknown> = {}) =>
      JSON.stringify({
        operation,
        holder_id: holderIdRef.current,
        session_label: sessionLabelRef.current,
        ...extra,
      }),
    [],
  );

  const postLease = useCallback(
    async (operation: string, extra: Record<string, unknown> = {}) => {
      const r = await fetch(apiUrl('/api/ndc/live/lease'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: leaseBody(operation, extra),
      });
      const data = await r.json().catch(() => null);
      return { ok: r.ok, status: r.status, data };
    },
    [leaseBody],
  );

  const acquireLease = useCallback(async () => {
    try {
      const { ok, status, data } = await postLease('acquire');
      const lease = data?.lease;
      if (ok && lease?.lease_id) {
        leaseRef.current = {
          lease_id: lease.lease_id,
          holder_id: lease.holder_id,
          session_label: lease.session_label,
        };
        setLeaseId(lease.lease_id);
        setStatus(`Control lease ${lease.lease_id}`);
        return leaseRef.current;
      }
      leaseRef.current = null;
      setLeaseId(null);
      const code =
        (typeof data?.detail?.code === 'string' && data.detail.code) ||
        (typeof data?.detail === 'string' && data.detail) ||
        `HTTP ${status}`;
      setStatus(`Control lease refused [${code}]`);
    } catch {
      leaseRef.current = null;
      setLeaseId(null);
    }
    return null;
  }, [postLease]);

  useEffect(() => {
    if (!live) return;
    let cancelled = false;
    let timer: number | null = null;

    const acquire = async () => {
      const lease = await acquireLease();
      if (cancelled && lease) {
        // The view was paused while the acquire was in flight: give it back.
        void fetch(apiUrl('/api/ndc/live/lease'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operation: 'release',
            reason: 'disconnect',
            lease_id: lease.lease_id,
            holder_id: lease.holder_id,
            session_label: lease.session_label,
          }),
        }).catch(() => undefined);
      }
      return lease;
    };

    const beat = async () => {
      const cur = leaseRef.current;
      if (!cur) {
        await acquire();
        return;
      }
      try {
        const { ok } = await postLease('heartbeat', { lease_id: cur.lease_id });
        // A beat that is refused means silence, a release or another holder
        // ended this lease. Take a new one; do not pretend the old one lives.
        if (!ok) {
          leaseRef.current = null;
          setLeaseId(null);
          await acquire();
        }
      } catch {
        // Keep the timer alive; the next beat tries again.
      }
    };
    const onVisible = () => {
      // Timers can be throttled while the window is minimized. Beat at once
      // when the view comes back so the lease is live before the next action.
      if (document.visibilityState === 'visible') void beat();
    };

    setChannelTransport(LIVE_STREAM_TRANSPORT);
    setChannelConnected(true);
    void acquire();
    if (typeof window !== 'undefined') {
      timer = window.setInterval(() => {
        void beat();
      }, LEASE_HEARTBEAT_MS);
      document.addEventListener('visibilitychange', onVisible);
    }

    return () => {
      cancelled = true;
      if (timer !== null && typeof window !== 'undefined') window.clearInterval(timer);
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisible);
      }
      setChannelConnected(false);
      setChannelTransport('http-fallback');
      const cur = leaseRef.current;
      leaseRef.current = null;
      setLeaseId(null);
      if (cur) {
        // Leaving live view is a disconnect, and a disconnect ends the session.
        void fetch(apiUrl('/api/ndc/live/lease'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            operation: 'release',
            reason: 'disconnect',
            lease_id: cur.lease_id,
            holder_id: cur.holder_id,
            session_label: cur.session_label,
          }),
        }).catch(() => undefined);
      }
    };
  }, [live, postLease, acquireLease]);

  useEffect(() => {
    void syncOverlayState();
  }, [syncOverlayState]);

  useEffect(() => {
    if (!live) {
      clearStreamFailure();
      return;
    }
    clearStreamFailure();
    setStreamNonce(Date.now());
    void syncOverlayState();
  }, [live, monitor, fps, syncOverlayState, clearStreamFailure]);

  const sendControl = useCallback(
    async (
      act: string,
      params: Record<string, unknown> = {},
      focusTarget?: HTMLElement | null,
    ): Promise<ControlOutcome> => {
      const postControl = async (): Promise<ControlOutcome & { status?: number }> => {
        const lease = leaseRef.current;
        try {
          const r = await fetch(apiUrl('/api/ndc/live/control'), {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: act,
              params,
              ...(lease
                ? { lease_id: lease.lease_id, holder_id: lease.holder_id, session_label: lease.session_label }
                : {}),
            }),
          });
          const data = await r.json().catch(() => ({}));
          if (!r.ok) {
            const code =
              (typeof data?.code === 'string' && data.code) ||
              (typeof data?.error?.code === 'string' && data.error.code) ||
              (typeof data?.detail?.code === 'string' && data.detail.code) ||
              `HTTP ${r.status}`;
            const message =
              (typeof data?.message === 'string' && data.message) ||
              (typeof data?.error?.message === 'string' && data.error.message) ||
              (typeof data?.detail?.message === 'string' && data.detail.message) ||
              (typeof data?.detail === 'string' ? data.detail : undefined) ||
              code;
            setControlRefusal({ action: act, code, message });
            setStatus(`Refused ${act} [${code}]`);
            setLastChannelEvent({
              type: 'control.ack',
              control: { action: act, status: 'refused' },
              transport: LIVE_STREAM_TRANSPORT,
              timestamp: Date.now(),
            });
            return { accepted: false, code, status: r.status };
          }
          // A 2xx is not a success. ok:false or verified:false means the effect
          // was not observed, and the UI must not call that "sent".
          if (data?.ok === false || data?.verified === false) {
            const code =
              (typeof data?.code === 'string' && data.code) ||
              (typeof data?.error?.code === 'string' && data.error.code) ||
              'not_verified';
            setControlRefusal({ action: act, code, message: `Not observed [${code}]` });
            setStatus(`Not observed ${act} [${code}]`);
            return { accepted: false, code, verified: false, status: r.status };
          }
          setControlRefusal(null);
          setLastChannelEvent({
            type: 'control.ack',
            control: { action: act, status: typeof data?.status === 'string' ? data.status : 'ok' },
            transport: LIVE_STREAM_TRANSPORT,
            timestamp: Date.now(),
          });
          // Stay on Feed is opt-in. When it is off, nothing re-focuses or
          // re-pins the Niblit window after a control, so the user can keep
          // working in another app or keep Niblit minimized.
          if (stayOnFeedRef.current && liveRef.current) {
            focusTarget?.focus({ preventScroll: true });
          }
          const observed = typeof data?.verified === 'boolean' ? data.verified : undefined;
          setStatus(`Sent ${act} (${observed === true ? 'verified' : 'done'})`);
          return { accepted: true, verified: observed, status: r.status };
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Control failed';
          setControlRefusal({ action: act, code: 'network', message });
          setStatus(message);
          return { accepted: false, code: 'network' };
        }
      };

      let outcome = await postControl();
      if (
        !outcome.accepted &&
        liveRef.current &&
        (outcome.code === 'lease_required' || outcome.code === 'lease_mismatch')
      ) {
        // A minimized page can have throttled heartbeats, so the lease may have
        // expired while the view was hidden. Take a fresh lease and retry once.
        const fresh = await acquireLease();
        if (fresh) outcome = await postControl();
      }
      return { accepted: outcome.accepted, code: outcome.code, verified: outcome.verified };
    },
    [acquireLease],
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
    ? apiUrl(
        `/api/ndc/live/stream?monitor=${monitor}&fps=${fps}` +
          `&max_width=${LIVE_STREAM_MAX_WIDTH}&quality=${LIVE_STREAM_QUALITY}` +
          `&holder_id=${encodeURIComponent(holderIdRef.current)}` +
          `&session_label=${encodeURIComponent(sessionLabelRef.current)}&_t=${streamNonce}`,
      )
    : '';

  /**
   * An <img> cannot read the body of a failed load, so a refused stream used to
   * look like an endless reconnect with no reason. Fetch the same URL once and
   * show the refusal text: a 429 carrying "the live view is already held" must
   * reach the person, not only the network log.
   */
  const reportStreamRefusal = useCallback(async () => {
    if (!streamUrl) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch(streamUrl, {
        signal: controller.signal,
        headers: { Accept: 'application/json' },
      });
      const contentType = response.headers.get('content-type') || '';
      if (response.ok && !contentType.includes('json')) {
        // Backend already returns 200: clear the error and reconnect once with
        // backoff instead of hammering the single view slot.
        clearStreamRetryTimer();
        streamFailureRef.current = null;
        setStreamFailure(null);
        const delay = nextStreamRetryDelay(streamRetryAttemptRef.current);
        streamRetryAttemptRef.current += 1;
        if (liveRef.current) {
          setStatus('Live stream is available. Reconnecting…');
          scheduleStreamRetry(delay);
        }
        return;
      }
      const data = await response.json().catch(() => null);
      const failure = classifyStreamFailure(
        response.status,
        data,
        response.headers.get('retry-after'),
      );
      streamFailureRef.current = failure;
      setStreamFailure(failure);
      if (failure.retryable) {
        const delay = nextStreamRetryDelay(streamRetryAttemptRef.current, failure.retryAfterMs);
        streamRetryAttemptRef.current += 1;
        setStatus(`${failure.message} Retrying in ${Math.ceil(delay / 1000)}s.`);
        scheduleStreamRetry(delay);
      } else {
        clearStreamRetryTimer();
        setStatus(failure.message);
      }
    } catch (err) {
      // A deliberate probe abort (timeout/cleanup) is not a refusal.
      if (err instanceof DOMException && err.name === 'AbortError') return;
      const failure = classifyStreamFailure(null, null, null);
      streamFailureRef.current = failure;
      setStreamFailure(failure);
      const delay = nextStreamRetryDelay(streamRetryAttemptRef.current);
      streamRetryAttemptRef.current += 1;
      setStatus(`${failure.message} Retrying in ${Math.ceil(delay / 1000)}s.`);
      scheduleStreamRetry(delay);
    } finally {
      window.clearTimeout(timer);
      controller.abort();
    }
  }, [streamUrl, clearStreamRetryTimer, scheduleStreamRetry]);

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
      controlRefusal,
      streamFailure,
      toggleLive,
      refreshStream,
      retryStream,
      noteStreamLoaded,
      reportStreamRefusal,
      syncOverlayState,
      setRemoteOverlay,
      channelTransport,
      channelConnected,
      lastChannelEvent,
      leaseId,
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
      leaseId,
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
      controlRefusal,
      streamFailure,
      toggleLive,
      refreshStream,
      retryStream,
      noteStreamLoaded,
      reportStreamRefusal,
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
