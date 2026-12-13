import type { McsTimeframe, McsView } from './types';

/** A missing or unusable value reads as an em dash and the word "none". */
export const NONE = '— none';

/**
 * Display a price the service sent. The value is never rounded and never
 * replaced with a zero: a null or non-number is reported as none.
 */
export function formatPrice(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return NONE;
  return String(value);
}

/** Same rule for non-price numbers (RSI, bar counts, token counts). */
export const formatValue = formatPrice;

// Both the desk label (H1) and the service token (1h) must resolve: the view
// document reports the service token, and the control uses the label.
const timeoutSeconds: Record<string, number> = {
  M5: 300,
  M15: 900,
  H1: 3600,
  H4: 14400,
  D1: 86400,
  '5m': 300,
  '15m': 900,
  '1h': 3600,
  '4h': 14400,
  '1d': 86400,
};

function timeframeSeconds(timeframe: string): number {
  return timeoutSeconds[timeframe] ?? timeoutSeconds[(timeframe || '').toUpperCase()] ?? 900;
}

/** A read is stale once its closed bar is two timeframes old or older. */
export function freshnessOf(view: Pick<McsView, 'as_of_bar_close' | 'timeframe'>, nowMs: number): 'fresh' | 'stale' {
  if (typeof view.as_of_bar_close !== 'number' || !Number.isFinite(view.as_of_bar_close)) return 'stale';
  const age = nowMs / 1000 - view.as_of_bar_close;
  return age > timeframeSeconds(view.timeframe) * 2 ? 'stale' : 'fresh';
}

/** Unix seconds to a real local date and time, with the zone named. */
export function formatLocalTime(seconds: unknown, nowMs = Date.now()): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds)) return NONE;
  const date = new Date(seconds * 1000);
  if (Number.isNaN(date.getTime())) return NONE;
  const formatted = date.toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  });
  const age = Math.max(0, Math.round(nowMs / 1000 - seconds));
  return `${formatted} · ${formatAge(age)} ago`;
}

function formatAge(seconds: number): string {
  if (seconds < 90) return `${seconds}s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.round(hours / 24)}d`;
}

/** Render one swing record from whatever fields the service put on it.
 * The real service sends `{index, kind, price}`, so that shape reads compact.
 */
export function describeSwing(swing: unknown): string {
  if (swing === null || swing === undefined) return NONE;
  if (typeof swing === 'number' || typeof swing === 'string') return String(swing);
  if (typeof swing !== 'object') return String(swing);
  const record = swing as Record<string, unknown>;
  const kind = typeof record.kind === 'string' ? record.kind : '';
  const price = typeof record.price === 'number' ? String(record.price) : '';
  const index = typeof record.index === 'number' ? `bar ${record.index}` : '';
  if (price) return [kind, price, index ? `(${index})` : ''].filter(Boolean).join(' ');
  const entries = Object.entries(record);
  if (entries.length === 0) return NONE;
  return entries
    .map(([key, value]) => `${key} ${value === null || value === undefined ? NONE : String(value)}`)
    .join(' · ');
}

/** The desk label and the service token for each timeframe. */
export const WIRE_TIMEFRAMES: Record<McsTimeframe, string> = {
  M5: '5m',
  M15: '15m',
  H1: '1h',
  H4: '4h',
  D1: '1d',
};

/** Send the token the service names in its own error ("timeframe_unsupported: h1"). */
export function wireTimeframe(timeframe: string): string {
  return WIRE_TIMEFRAMES[timeframe as McsTimeframe] ?? timeframe.toLowerCase();
}
