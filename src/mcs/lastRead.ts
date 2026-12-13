import { MCS_TIMEFRAMES, type McsTimeframe } from './types';

const LAST_READ_KEY = 'niblit.mcs.lastRead';
const RECENT_KEY = 'niblit.mcs.recentSymbols';
const RECENT_LIMIT = 6;

export interface LastRead {
  symbol: string;
  timeframe: McsTimeframe;
}

function store(): Storage | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return null;
    return window.localStorage;
  } catch {
    return null;
  }
}

function asTimeframe(value: unknown): McsTimeframe | null {
  return MCS_TIMEFRAMES.includes(value as McsTimeframe) ? (value as McsTimeframe) : null;
}

/** The symbol and timeframe this desk last asked about, if any. */
export function readLastRead(): LastRead | null {
  const storage = store();
  if (!storage) return null;
  try {
    const raw = storage.getItem(LAST_READ_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { symbol?: unknown; timeframe?: unknown };
    const symbol = typeof parsed.symbol === 'string' ? parsed.symbol.trim() : '';
    const timeframe = asTimeframe(parsed.timeframe);
    if (!symbol || !timeframe) return null;
    return { symbol, timeframe };
  } catch {
    return null;
  }
}

export function recordLastRead(last: LastRead): void {
  const storage = store();
  if (!storage) return;
  try {
    storage.setItem(LAST_READ_KEY, JSON.stringify(last));
    const recent = readRecentSymbols().filter((name) => name !== last.symbol);
    recent.unshift(last.symbol);
    storage.setItem(RECENT_KEY, JSON.stringify(recent.slice(0, RECENT_LIMIT)));
  } catch {
    /* A full or blocked store must not break a read. */
  }
}

export function readRecentSymbols(): string[] {
  const storage = store();
  if (!storage) return [];
  try {
    const raw = storage.getItem(RECENT_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((name): name is string => typeof name === 'string');
  } catch {
    return [];
  }
}

/** Known names from the service plus recent names, de-duplicated, recents first. */
export function mergeSymbolNames(known: string[], recent: string[]): string[] {
  const seen = new Set<string>();
  const merged: string[] = [];
  for (const name of [...recent, ...known]) {
    const clean = name.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    merged.push(clean);
  }
  return merged;
}
