export type Tone = 'ok' | 'warn' | 'bad' | 'muted';

export function toneFor(...values: Array<string | null | undefined>): Tone {
  const state = values.filter(Boolean).join(' ').toLowerCase();
  if (!state) return 'muted';
  // Negations first: FAIL, mismatch and missing must never read as ok.
  if (/fail|error|blocked|unavailable|offline|unreachable|conflict|missing|mismatch|bad|denied/.test(state)) return 'bad';
  if (/not[_-]?ready|not[_-]?verified|unverified|degraded|warning|partial|pending|probing|skipped|stale|warn/.test(state)) return 'warn';
  if (/ready|healthy|available|verified|pass|ok|reported|match|good|listening/.test(state)) return 'ok';
  return 'muted';
}
