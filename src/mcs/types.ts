/** Contract types for the Market Cognition System (MCS) view document.
 *
 * These mirror the Cloud `POST /mcs/view` shape exactly. Nothing is added that
 * the service does not send, and nothing the service sends is dropped.
 */

export const MCS_TIMEFRAMES = ['M5', 'M15', 'H1', 'H4', 'D1'] as const;
export type McsTimeframe = (typeof MCS_TIMEFRAMES)[number];

export interface McsStructure {
  trend: string;
  zone_high: number | null;
  zone_low: number | null;
  /** Swing records. The service owns this shape, so each entry is rendered
   * from its own fields and never re-interpreted here. */
  swings: unknown;
}

export interface McsDivergence {
  name: string;
  direction: string;
  bars: number | null;
  reason: string;
  /** The real service also sends the price levels the divergence spans. */
  price_levels?: Array<number | null> | null;
}

export interface McsMomentum {
  rsi14: number | null;
  regime: string;
  divergence: McsDivergence | null;
}

export interface McsPattern {
  name: string;
  bars: number | null;
  direction: string;
  reason: string;
}

export interface McsSequence {
  kind: string;
  direction: string;
  complete: boolean;
}

export interface McsInvalidation {
  price: number | null;
  kind: string;
  reason: string;
}

export interface McsContributor {
  source: string;
  evidence: string;
}

export interface McsConfidence {
  band: string;
  why: string;
}

export interface McsModelSummary {
  model: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
}

/** The model step the real service sends. `view` holds the deterministic text;
 * `summary.text` holds the model's text, and `refusal` says why the model step
 * was refused when `refused` is true. */
export interface McsSummary {
  version: string;
  refused: boolean;
  model: string;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  text: string;
  refusal?: string | null;
}

export interface McsView {
  trace_id: string;
  symbol: string;
  timeframe: string;
  /** Unix seconds of a CLOSED bar. Formatted in the user's local zone. */
  as_of_bar_close: number;
  structure: McsStructure;
  momentum: McsMomentum;
  patterns: McsPattern[];
  sequence: McsSequence;
  view: string;
  confirmation: string;
  invalidation: McsInvalidation;
  contributors: McsContributor[];
  confidence: McsConfidence;
  /** The model summary step, as the real service sends it. */
  summary?: McsSummary | null;
  /** Older shape kept for compatibility: a bare model line. */
  model?: McsModelSummary | null;
}

export type McsReadResult =
  | { status: 'view'; view: McsView; receivedAt: number }
  | { status: 'refused'; code: string; reason: string; nearMatches: string[]; receivedAt: number }
  | { status: 'unreachable'; code: 'mcs_unreachable'; reason: string; receivedAt: number };

export interface McsHealth {
  reachable: boolean;
  state: string;
  /** The service's own capability claim, when it reports one. */
  capability?: string;
  /** The service's own order-path claim, when it reports one. */
  orderPath?: boolean;
}
