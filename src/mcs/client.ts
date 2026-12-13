import { cloudUrl, mcsUrl } from '../config/api';
import { wireTimeframe } from './format';
import type { McsHealth, McsReadResult, McsView } from './types';

/** Read-only client for the Market Cognition System routes on Cloud.
 *
 * Only three calls exist: the health read, the view read, and the symbol name
 * list. There is no order path in this module, so no screen built on it can
 * place, change or cancel an order.
 */
export interface McsClient {
  health(): Promise<McsHealth>;
  read(symbol: string, timeframe: string): Promise<McsReadResult>;
  symbols(): Promise<string[]>;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function firstString(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

function nameList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const names: string[] = [];
  for (const item of value) {
    // Names keep the service's own case: Niblit symbols end in a lowercase
    // unit letter (BTCUSDm), so uppercasing them would break the retry.
    if (typeof item === 'string' && item.trim()) {
      names.push(item.trim());
    } else if (item && typeof item === 'object') {
      const record = asRecord(item);
      const name = firstString(record.symbol, record.name, record.value);
      if (name) names.push(name);
    }
  }
  return names;
}

/** The real service writes near matches into the text of `detail`:
 * `"USA500 (near matches: US500, AUS200, EU50)"`. */
function nearMatchesFromText(text: string): string[] {
  const match = /near matches?:\s*([^)]+)\)/i.exec(text);
  if (!match) return [];
  return match[1]
    .split(',')
    .map((name) => name.trim())
    .filter(Boolean);
}

/** Pull near matches from every shape the service is known to use. */
export function parseNearMatches(payload: unknown): string[] {
  const root = asRecord(payload);
  const detail = asRecord(root.detail);
  const error = asRecord(root.error);
  const listed = nameList(root.near_matches ?? detail.near_matches ?? error.near_matches ?? root.nearMatches ?? detail.nearMatches);
  const inline = typeof root.detail === 'string' ? nearMatchesFromText(root.detail) : [];
  return [...listed, ...inline].filter((name, index, all) => all.indexOf(name) === index);
}

function withoutNearMatchText(text: string): string {
  return text.replace(/\s*\(near matches?:[^)]*\)/i, '').trim();
}

/** Map an MCS error body to a code and a plain reason. Never returns empty text.
 * The real service answers `{"error": "symbol_unavailable", "detail": "USA500 (near matches: ...)"}`,
 * so `error` carries the code and `detail` carries the name plus any near matches.
 */
export function parseFailure(
  status: number,
  payload: unknown,
  symbol = '',
): { code: string; reason: string; nearMatches: string[] } {
  const root = asRecord(payload);
  const detail = asRecord(root.detail);
  const error = asRecord(root.error);
  const detailText = typeof root.detail === 'string' ? withoutNearMatchText(root.detail) : '';
  const code = firstString(root.code, detail.code, error.code, typeof root.error === 'string' ? root.error : '');
  let reason = firstString(
    root.reason,
    detail.reason,
    root.message,
    detail.message,
    error.reason,
    error.message,
    detailText,
    typeof root.error === 'string' && root.error !== code ? root.error : '',
  );
  const name = symbol || reason;
  if (code === 'symbol_unavailable' && (!reason || reason === symbol || reason === detailText)) {
    reason = `${name || 'That symbol'} is not a symbol this service carries.`;
  }
  if (code === 'timeframe_unsupported' && reason && reason === detailText) {
    reason = `"${reason}" is not a timeframe this service carries.`;
  }
  return {
    code: code || 'mcs_error_without_code',
    reason: reason || `The MCS service returned HTTP ${status} with no explanation.`,
    nearMatches: parseNearMatches(payload),
  };
}

function isViewDocument(value: unknown): boolean {
  const record = asRecord(value);
  return typeof record.trace_id === 'string' && typeof record.view === 'string' && typeof record.as_of_bar_close === 'number';
}

/** Pure response mapping, so the refusal contract is testable without a server. */
export function parseViewResponse(status: number, payload: unknown, receivedAt = Date.now(), symbol = ''): McsReadResult {
  if (status >= 200 && status < 300 && isViewDocument(payload)) {
    return { status: 'view', view: payload as McsView, receivedAt };
  }
  if (status >= 200 && status < 300) {
    return {
      status: 'refused',
      code: 'mcs_error_without_code',
      reason: 'The MCS service returned a response that is not a view document.',
      nearMatches: [],
      receivedAt,
    };
  }
  const failure = parseFailure(status, payload, symbol);
  return { status: 'refused', code: failure.code, reason: failure.reason, nearMatches: failure.nearMatches, receivedAt };
}

export function parseSymbols(payload: unknown): string[] {
  if (Array.isArray(payload)) return nameList(payload);
  const root = asRecord(payload);
  return nameList(root.symbols ?? root.data ?? root.items ?? root.names);
}

export function parseHealth(payload: unknown): McsHealth {
  const root = asRecord(payload);
  const state = firstString(root.status, root.state, root.health);
  const capability = firstString(root.capability);
  const orderPath = typeof root.order_path === 'boolean' ? root.order_path : undefined;
  const extra = {
    ...(capability ? { capability } : {}),
    ...(orderPath === undefined ? {} : { orderPath }),
  };
  if (state) return { reachable: true, state, ...extra };
  if (root.healthy === true) return { reachable: true, state: 'healthy', ...extra };
  if (root.healthy === false) return { reachable: true, state: 'unhealthy', ...extra };
  if (typeof root.service === 'string' && root.service.trim()) return { reachable: true, state: `${root.service.trim()} reported`, ...extra };
  return { reachable: true, state: 'reported', ...extra };
}

async function readBody(response: Response): Promise<unknown> {
  const text = await response.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Live client. The base URL comes from config/env through cloudUrl(). */
export const liveMcsClient: McsClient = {
  async health() {
    try {
      const response = await fetch(mcsUrl('/health'), {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      });
      const payload = await readBody(response);
      if (!response.ok) return { reachable: false, state: `HTTP ${response.status}` };
      return parseHealth(payload);
    } catch {
      return { reachable: false, state: 'unreachable' };
    }
  },

  async read(symbol, timeframe) {
    try {
      // The service names its own timeframe tokens (5m, 15m, 1h, 4h, 1d).
      const response = await fetch(mcsUrl('/view'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ symbol, timeframe: wireTimeframe(timeframe) }),
        signal: AbortSignal.timeout(120000),
      });
      const payload = await readBody(response);
      return parseViewResponse(response.status, payload, Date.now(), symbol);
    } catch (error) {
      return {
        status: 'unreachable',
        code: 'mcs_unreachable',
        reason: error instanceof Error && error.message ? error.message : 'The MCS service did not answer.',
        receivedAt: Date.now(),
      };
    }
  },

  async symbols() {
    try {
      const response = await fetch(cloudUrl('/trading/market/symbols'), {
        headers: { Accept: 'application/json' },
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      });
      if (!response.ok) return [];
      return parseSymbols(await readBody(response));
    } catch {
      return [];
    }
  },
};
