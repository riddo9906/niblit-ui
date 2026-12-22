import { apiUrl } from '../config/api';

/**
 * The terminal runs fixed read-only Core commands. There is no free-text
 * command line and no write path: each entry is a GET whose route is declared
 * here, and the button only runs it while the character stands at the terminal.
 */
export interface CoreCommand {
  id: string;
  label: string;
  method: 'GET';
  path: string;
}

export const CORE_COMMANDS: CoreCommand[] = [
  { id: 'health', label: 'core health', method: 'GET', path: '/health' },
  { id: 'status', label: 'core status', method: 'GET', path: '/api/status' },
];

/** Where the request really goes. The panel shows this, so it is never implied. */
export type TerminalRoute = 'core' | 'dev-proxy';

export interface ResolvedRoute {
  url: string;
  via: TerminalRoute;
  reason: string;
}

/**
 * Core answers a cross-origin browser call with no Access-Control-Allow-Origin
 * header, so the browser refuses it. In a dev build the Vite server proxies
 * `/health` and `/api` to Core (vite.config.ts), so the same-origin path is
 * used instead and the panel says "dev proxy". A packaged app keeps the direct
 * Core URL from the desktop binding.
 */
export function resolveCoreRoute(path: string): ResolvedRoute {
  const direct = apiUrl(path);
  if (import.meta.env.DEV && typeof window !== 'undefined' && window.location) {
    const directOrigin = new URL(direct).origin;
    if (directOrigin !== window.location.origin) {
      return {
        url: new URL(path, window.location.origin).href,
        via: 'dev-proxy',
        reason: 'Core sends no Access-Control-Allow-Origin; the dev server proxy carries the call',
      };
    }
  }
  return { url: direct, via: 'core', reason: 'direct call to Core' };
}

export interface TerminalRun {
  command: CoreCommand;
  url: string;
  via: TerminalRoute;
  reason: string;
  started_at: string;
  duration_ms: number;
  ok: boolean;
  status: number | null;
  body: string;
  error: string | null;
}

const MAX_BODY = 4000;

/** Run one command. A failure is returned as written, never replaced by a guess. */
export async function runCoreCommand(command: CoreCommand): Promise<TerminalRun> {
  const route = resolveCoreRoute(command.path);
  const started = performance.now();
  const startedAt = new Date().toISOString();
  try {
    const response = await fetch(route.url, {
      method: command.method,
      cache: 'no-store',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(6000),
    });
    const text = await response.text();
    return {
      command,
      url: route.url,
      via: route.via,
      reason: route.reason,
      started_at: startedAt,
      duration_ms: Math.round(performance.now() - started),
      ok: response.ok,
      status: response.status,
      body: text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}\n… truncated at ${MAX_BODY} chars (${text.length} total)` : text,
      error: null,
    };
  } catch (error) {
    return {
      command,
      url: route.url,
      via: route.via,
      reason: route.reason,
      started_at: startedAt,
      duration_ms: Math.round(performance.now() - started),
      ok: false,
      status: null,
      body: '',
      error: error instanceof Error ? `${error.name}: ${error.message}` : String(error),
    };
  }
}
