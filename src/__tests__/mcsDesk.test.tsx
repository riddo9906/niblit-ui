import { describe, it, expect } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import McsDesk, { createDeskState, mcsReducer } from '../mcs/McsDesk';
import { parseFailure, parseSymbols, type McsClient } from '../mcs/client';
import { formatLocalTime, formatPrice, freshnessOf, wireTimeframe } from '../mcs/format';
import { loadView } from '../mcs/loader';
import type { McsReadResult, McsView } from '../mcs/types';

// A recent closed bar, so the view reads fresh by the desk's own rule.
const AS_OF = Math.floor(Date.now() / 1000) - 120;

function fixtureView(overrides: Partial<McsView> = {}): McsView {
  return {
    trace_id: 'trace-abc-123',
    symbol: 'BTCUSDm',
    timeframe: 'M15',
    as_of_bar_close: AS_OF,
    structure: {
      trend: 'up',
      zone_high: 43210.5,
      zone_low: 42804.25,
      swings: [{ kind: 'low', price: 42804.25, at: AS_OF - 900 }],
    },
    momentum: {
      rsi14: 61.4,
      regime: 'trending',
      divergence: { name: 'lower high into resistance', direction: 'bearish', bars: 3, reason: 'RSI14 printed a lower high.' },
    },
    patterns: [{ name: 'extension from the zone', bars: 2, direction: 'up', reason: 'Two closed bars held above the zone high.' }],
    sequence: { kind: 'pullback then continuation', direction: 'up', complete: true },
    view: 'Price holds above the prior zone high after a shallow pullback.',
    confirmation: 'A close above 43210.5 with RSI14 above 55.',
    invalidation: { price: 42804.25, kind: 'close below zone low', reason: 'A close below the zone low removes the structure.' },
    contributors: [{ source: 'structure', evidence: 'Zone bounds from the last two closed swings.' }],
    confidence: { band: 'medium', why: 'Structure and momentum agree; divergence lowers the band.' },
    summary: {
      version: 'mcs.summary.v1',
      refused: false,
      model: 'llama.cpp/default',
      prompt_tokens: 1625,
      completion_tokens: 135,
      text: 'Price holds above the prior zone high after a shallow pullback.',
    },
    ...overrides,
  };
}

function fakeClient(read: McsClient['read']): McsClient & { calls: Array<[string, string]> } {
  const calls: Array<[string, string]> = [];
  return {
    calls,
    health: async () => ({ reachable: true, state: 'ok' }),
    symbols: async () => ['BTCUSDm', 'XAUUSDm'],
    read: async (symbol, timeframe) => {
      calls.push([symbol, timeframe]);
      return read(symbol, timeframe);
    },
  };
}

function render(initialState: ReturnType<typeof createDeskState>): string {
  return renderToStaticMarkup(<McsDesk client={fakeClient(async () => ({ status: 'view', view: fixtureView(), receivedAt: Date.now() }))} initialState={initialState} />);
}

describe('MCS desk — a full view', () => {
  it('renders the plain-text view first, then every confirmed fact, then provenance', () => {
    const markup = render(createDeskState('BTCUSDm', 'M15', { status: 'view', view: fixtureView(), receivedAt: Date.now() }));

    // The view text comes before the confirmed facts.
    expect(markup.indexOf('Price holds above the prior zone high')).toBeGreaterThan(-1);
    expect(markup.indexOf('Price holds above the prior zone high')).toBeLessThan(markup.indexOf('<h3>Structure</h3>'));

    // Structure, including the swings the service sent.
    expect(markup).toContain('Structure');
    expect(markup).toContain('43210.5');
    expect(markup).toContain('42804.25');
    // The real swing shape {index, kind, price} reads compact.
    expect(markup).toContain('low 42804.25');
    // Momentum.
    expect(markup).toContain('61.4');
    expect(markup).toContain('trending');
    expect(markup).toContain('lower high into resistance');
    // Patterns and sequence.
    expect(markup).toContain('extension from the zone');
    expect(markup).toContain('pullback then continuation');
    // Confirmation and the invalidation level, labelled.
    expect(markup).toContain('Confirmation');
    expect(markup).toContain('The level that ends the idea');
    expect(markup).toContain('close below zone low');
    // Provenance: trace id, local closed-bar time, contributors, confidence, model.
    expect(markup).toContain('trace-abc-123');
    expect(markup).toContain(formatLocalTime(AS_OF));
    expect(markup).toContain('Zone bounds from the last two closed swings.');
    expect(markup).toContain('medium');
    expect(markup).toContain('divergence lowers the band');
    expect(markup).toContain('llama.cpp/default');
    expect(markup).toContain('mcs.summary.v1');
    expect(markup).toContain('1625');
    expect(markup).toContain('135');
    expect(markup).toContain('SUMMARY OK');
    expect(markup).toContain('Fresh closed bar');
    // Read-only: no trade control and no probability anywhere.
    expect(markup.toLowerCase()).not.toContain('>buy');
    expect(markup.toLowerCase()).not.toContain('>sell');
    expect(markup).not.toContain('%');
  });

  it('marks a stale closed bar differently from a fresh one', () => {
    const stale = fixtureView({ as_of_bar_close: Math.floor(Date.now() / 1000) - 5 * 86400 });
    expect(freshnessOf(stale, Date.now())).toBe('stale');
    const markup = render(createDeskState('BTCUSDm', 'M15', { status: 'view', view: stale, receivedAt: Date.now() }));
    expect(markup).toContain('Stale closed bar');
    expect(markup).toContain('STALE');
    expect(markup).not.toContain('Fresh closed bar');
  });
});

describe('MCS desk — the model summary', () => {
  it('shows a refused summary clearly and keeps the deterministic view readable', () => {
    const view = fixtureView({
      summary: {
        version: 'mcs.summary.v1',
        refused: true,
        model: 'llama.cpp/default',
        prompt_tokens: 1601,
        completion_tokens: 0,
        text: '',
        refusal: 'the summary named a price objective, which the contract forbids',
      },
    });
    const markup = render(createDeskState('US500', 'H1', { status: 'view', view, receivedAt: Date.now() }));

    expect(markup).toContain('SUMMARY REFUSED');
    expect(markup).toContain('the summary named a price objective, which the contract forbids');
    // The deterministic text is still on screen, and still first.
    expect(markup).toContain('Price holds above the prior zone high after a shallow pullback.');
    expect(markup.indexOf('Price holds above the prior zone high')).toBeLessThan(markup.indexOf('Model summary'));
  });

  it('says so when the model text matches the deterministic view', () => {
    const markup = render(createDeskState('US500', 'H1', { status: 'view', view: fixtureView(), receivedAt: Date.now() }));
    expect(markup).toContain('The model text is the same as the deterministic view above.');
  });
});

describe('MCS wire contract', () => {
  it('sends the timeframe token the real service names', () => {
    expect(wireTimeframe('M5')).toBe('5m');
    expect(wireTimeframe('M15')).toBe('15m');
    expect(wireTimeframe('H1')).toBe('1h');
    expect(wireTimeframe('H4')).toBe('4h');
    expect(wireTimeframe('D1')).toBe('1d');
  });

  it('reads near matches out of the real detail text', () => {
    const parsed = parseFailure(404, { error: 'symbol_unavailable', detail: 'USA500 (near matches: US500, AUS200, EU50)' }, 'USA500');
    expect(parsed.code).toBe('symbol_unavailable');
    expect(parsed.nearMatches).toEqual(['US500', 'AUS200', 'EU50']);
    expect(parsed.reason).toBe('USA500 is not a symbol this service carries.');
  });
});

describe('MCS desk — a refusal', () => {
  it('shows the error code and its reason plainly, not a blank panel', () => {
    const markup = render(
      createDeskState('FORMING', 'M5', {
        status: 'refused',
        code: 'mcs_refuses_forming_bar',
        reason: 'The newest bar is still forming.',
        nearMatches: [],
        receivedAt: Date.now(),
      }),
    );
    expect(markup).toContain('mcs_refuses_forming_bar');
    expect(markup).toContain('The newest bar is still forming.');
    expect(markup).toContain('REFUSED');
    expect(markup).not.toContain('Fresh closed bar');
    expect(markup).not.toContain('Reading…');
  });

  it('reads codes and near matches from the documented error shapes', () => {
    const parsed = parseFailure(422, {
      detail: { code: 'symbol_unavailable', reason: 'No such symbol.', near_matches: [{ symbol: 'XAUUSDm' }] },
    });
    expect(parsed.code).toBe('symbol_unavailable');
    expect(parsed.reason).toBe('No such symbol.');
    expect(parsed.nearMatches).toEqual(['XAUUSDm']);
  });

  it('reads a symbol name list from an object or a bare array', () => {
    expect(parseSymbols({ symbols: ['BTCUSDm', { name: 'XAUUSDm' }] })).toEqual(['BTCUSDm', 'XAUUSDm']);
    expect(parseSymbols(['EURUSDm'])).toEqual(['EURUSDm']);
  });
});

describe('MCS desk — symbol_unavailable near matches', () => {
  const refused: McsReadResult = {
    status: 'refused',
    code: 'symbol_unavailable',
    reason: 'No such symbol.',
    nearMatches: ['BTCUSDm', 'XAUUSDm'],
    receivedAt: Date.now(),
  };

  it('renders each near match as a clickable chip', () => {
    const markup = render(createDeskState('UNKNOWN', 'M15', refused));
    expect(markup).toContain('symbol_unavailable');
    expect(markup).toContain('data-mcs-symbol="BTCUSDm"');
    expect(markup).toContain('data-mcs-symbol="XAUUSDm"');
    expect(markup).toContain('<button');
  });

  it('retries the read at the chip symbol and settles a fresh view', async () => {
    const client = fakeClient(async () => ({ status: 'view', view: fixtureView({ symbol: 'XAUUSDm' }), receivedAt: Date.now() }));
    const retried = mcsReducer(createDeskState('UNKNOWN', 'M15', refused), { type: 'retry', symbol: 'XAUUSDm' });
    expect(retried.symbol).toBe('XAUUSDm');
    expect(retried.status).toBe('reading');

    const result = await loadView(client, retried.symbol, retried.timeframe);
    expect(client.calls).toEqual([['XAUUSDm', 'M15']]);
    expect(result.status).toBe('view');
  });
});

describe('MCS desk — a null price', () => {
  it('shows an em dash and the word none, never a zero', () => {
    const view = fixtureView({
      structure: { trend: 'unclear', zone_high: null, zone_low: null, swings: [] },
      invalidation: { price: null, kind: 'unknown', reason: 'The service did not report a level.' },
      momentum: { rsi14: null, regime: 'unclear', divergence: null },
      patterns: [],
      summary: null,
    });
    const markup = render(createDeskState('NULLPRICE', 'H1', { status: 'view', view, receivedAt: Date.now() }));

    expect(formatPrice(null)).toBe('— none');
    expect(markup).toContain('The level that ends the idea');
    expect(markup).toContain('— none');
    expect(markup).not.toMatch(/>0\.00</);
    expect(markup).not.toMatch(/>0</);
    expect(markup).toContain('Divergence');
  });
});
