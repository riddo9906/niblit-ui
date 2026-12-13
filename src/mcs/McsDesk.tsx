import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { liveMcsClient, type McsClient } from './client';
import { describeSwing, formatLocalTime, formatPrice, formatValue, freshnessOf, NONE } from './format';
import { loadView } from './loader';
import { mergeSymbolNames, readLastRead, readRecentSymbols } from './lastRead';
import { MCS_TIMEFRAMES, type McsHealth, type McsReadResult, type McsTimeframe, type McsView } from './types';
import './mcs.css';

const DEFAULT_SYMBOL = 'BTCUSDm';
const DEFAULT_TIMEFRAME: McsTimeframe = 'M15';

export interface McsDeskState {
  symbol: string;
  timeframe: McsTimeframe;
  status: 'idle' | 'reading' | 'settled';
  result: McsReadResult | null;
}

export type McsDeskAction =
  | { type: 'symbol'; symbol: string }
  | { type: 'timeframe'; timeframe: McsTimeframe }
  | { type: 'reading' }
  | { type: 'settle'; result: McsReadResult }
  | { type: 'retry'; symbol: string };

export function createDeskState(
  symbol: string = DEFAULT_SYMBOL,
  timeframe: McsTimeframe = DEFAULT_TIMEFRAME,
  result: McsReadResult | null = null,
): McsDeskState {
  return { symbol, timeframe, status: result ? 'settled' : 'idle', result };
}

export function mcsReducer(state: McsDeskState, action: McsDeskAction): McsDeskState {
  switch (action.type) {
    case 'symbol':
      return { ...state, symbol: action.symbol };
    case 'timeframe':
      return { ...state, timeframe: action.timeframe };
    case 'reading':
      return { ...state, status: 'reading' };
    case 'settle':
      return { ...state, status: 'settled', result: action.result };
    case 'retry':
      return { ...state, symbol: action.symbol, status: 'reading' };
    default:
      return state;
  }
}

function swingLines(swings: unknown): string[] {
  if (!Array.isArray(swings) || swings.length === 0) return [NONE];
  return swings.map((swing) => describeSwing(swing));
}

function healthLabel(health: McsHealth | null): string {
  if (!health) return 'checking';
  if (!health.reachable) return `not reachable · ${health.state}`;
  const parts = [health.state];
  if (health.capability === 'read_only_market_cognition') parts.push('read-only');
  if (health.orderPath === false) parts.push('no order path');
  return parts.join(' · ');
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="mcs-fact">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function PatternRows({ patterns }: { patterns: McsView['patterns'] }) {
  if (!Array.isArray(patterns) || patterns.length === 0) return <p className="mcs-none">{NONE}</p>;
  return (
    <ul className="mcs-fact-list">
      {patterns.map((pattern, index) => (
        <li key={`${pattern.name}-${index}`}>
          <strong>{pattern.name}</strong>
          <span>
            {pattern.direction} · {formatValue(pattern.bars)} bars
          </span>
          <p>{pattern.reason}</p>
        </li>
      ))}
    </ul>
  );
}

function ViewCard({ view }: { view: McsView }) {
  const now = Date.now();
  const freshness = freshnessOf(view, now);
  const divergence = view.momentum.divergence;
  const summary = view.summary ?? null;
  const legacyModel = view.model ?? null;
  const swings = swingLines(view.structure.swings);
  return (
    <article className={`mcs-result mcs-result--${freshness}`} aria-label="MCS view">
      <header className="mcs-result-head">
        <div>
          <span className="mcs-kicker">VIEW · {view.symbol} {view.timeframe}</span>
          <h2>{freshness === 'fresh' ? 'Fresh closed bar' : 'Stale closed bar'}</h2>
        </div>
        <span className={`mcs-badge mcs-badge--${freshness}`}>
          {freshness === 'fresh' ? 'FRESH' : 'STALE'}
        </span>
      </header>

      <p className="mcs-view-text">{view.view}</p>

      <p className="mcs-read-at">Closed bar close · {formatLocalTime(view.as_of_bar_close, now)}</p>

      <div className="mcs-grid">
        <section className="mcs-block" aria-label="Structure">
          <h3>Structure</h3>
          <Fact label="Trend" value={view.structure.trend || NONE} />
          <Fact label="Zone high" value={formatPrice(view.structure.zone_high)} />
          <Fact label="Zone low" value={formatPrice(view.structure.zone_low)} />
          <div className="mcs-fact mcs-fact--wide">
            <span>Swings · {swings.length}</span>
            <div className="mcs-tags">
              {swings.map((line, index) => (
                <em key={`${line}-${index}`}>{line}</em>
              ))}
            </div>
          </div>
        </section>

        <section className="mcs-block" aria-label="Momentum">
          <h3>Momentum</h3>
          <Fact label="RSI14" value={formatValue(view.momentum.rsi14)} />
          <Fact label="Regime" value={view.momentum.regime || NONE} />
          {divergence ? (
            <div className="mcs-fact mcs-fact--wide">
              <span>Divergence</span>
              <strong>{divergence.name || NONE}</strong>
              <small>
                {divergence.direction} · {formatValue(divergence.bars)} bars
              </small>
              {Array.isArray(divergence.price_levels) && divergence.price_levels.length > 0 && (
                <small>levels {divergence.price_levels.map((level) => formatPrice(level)).join(' · ')}</small>
              )}
              <p>{divergence.reason}</p>
            </div>
          ) : (
            <Fact label="Divergence" value={NONE} />
          )}
        </section>

        <section className="mcs-block" aria-label="Patterns">
          <h3>Patterns</h3>
          <PatternRows patterns={view.patterns} />
        </section>

        <section className="mcs-block" aria-label="Sequence">
          <h3>Sequence</h3>
          <Fact label="Kind" value={view.sequence.kind || NONE} />
          <Fact label="Direction" value={view.sequence.direction || NONE} />
          <Fact label="Complete" value={view.sequence.complete ? 'yes' : 'no'} />
        </section>
      </div>

      <div className="mcs-pair">
        <section className="mcs-block mcs-block--confirm" aria-label="Confirmation">
          <h3>Confirmation</h3>
          <p className="mcs-prose">{view.confirmation || NONE}</p>
        </section>

        <section className="mcs-block mcs-block--invalidation" aria-label="Invalidation">
          <h3>Invalidation</h3>
          <p className="mcs-level-label">The level that ends the idea</p>
          <p className="mcs-level">{formatPrice(view.invalidation.price)}</p>
          <Fact label="Kind" value={view.invalidation.kind || NONE} />
          <p className="mcs-prose">{view.invalidation.reason || NONE}</p>
        </section>
      </div>

      <section
        className={summary?.refused ? 'mcs-summary mcs-summary--refused' : 'mcs-summary'}
        aria-label="Model summary"
      >
        <div className="mcs-summary-head">
          <h3>Model summary</h3>
          {summary && (
            <span className={summary.refused ? 'mcs-badge mcs-badge--refused' : 'mcs-badge mcs-badge--fresh'}>
              {summary.refused ? 'SUMMARY REFUSED' : 'SUMMARY OK'}
            </span>
          )}
        </div>
        {summary ? (
          <>
            <div className="mcs-provenance-grid">
              <Fact label="Model" value={summary.model || NONE} />
              <Fact label="Prompt tokens" value={formatValue(summary.prompt_tokens)} />
              <Fact label="Completion tokens" value={formatValue(summary.completion_tokens)} />
              <Fact label="Summary version" value={summary.version || NONE} />
            </div>
            {summary.refused ? (
              <p className="mcs-prose mcs-summary-refusal">
                The model step refused: {summary.refusal || 'the service did not report why.'} The deterministic view
                above is unchanged and stays readable.
              </p>
            ) : summary.text && summary.text !== view.view ? (
              <>
                <h4>Model text</h4>
                <p className="mcs-prose">{summary.text}</p>
              </>
            ) : (
              <p className="mcs-none">The model text is the same as the deterministic view above.</p>
            )}
          </>
        ) : legacyModel ? (
          <Fact
            label="Model"
            value={`${legacyModel.model} · prompt ${formatValue(legacyModel.prompt_tokens)} tokens · completion ${formatValue(legacyModel.completion_tokens)} tokens`}
          />
        ) : (
          <p className="mcs-none">{NONE}</p>
        )}
      </section>

      <section className="mcs-provenance" aria-label="Provenance">
        <h3>Provenance</h3>
        <div className="mcs-provenance-grid">
          <Fact label="Trace id" value={view.trace_id || NONE} />
          <Fact label="Closed bar close" value={formatLocalTime(view.as_of_bar_close, now)} />
          <Fact label="Confidence band" value={view.confidence.band || NONE} />
        </div>
        <p className="mcs-prose mcs-confidence-why">{view.confidence.why || NONE}</p>
        <h4>Contributors</h4>
        {Array.isArray(view.contributors) && view.contributors.length > 0 ? (
          <ul className="mcs-contributors">
            {view.contributors.map((contributor, index) => (
              <li key={`${contributor.source}-${index}`}>
                <strong>{contributor.source || NONE}</strong>
                <span>{contributor.evidence || NONE}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="mcs-none">{NONE}</p>
        )}
      </section>

      <p className="mcs-footnote">
        Read-only view of one closed bar. The desk has no order path: it cannot place, change or cancel anything.
      </p>
    </article>
  );
}

function RefusalCard({
  result,
  timeframe,
  onRetry,
}: {
  result: Extract<McsReadResult, { status: 'refused' | 'unreachable' }>;
  timeframe: McsTimeframe;
  onRetry: (symbol: string) => void;
}) {
  const nearMatches = result.status === 'refused' ? result.nearMatches : [];
  return (
    <article className="mcs-result mcs-result--refused" role="alert" aria-label="MCS refusal">
      <header className="mcs-result-head">
        <div>
          <span className="mcs-kicker">{result.status === 'unreachable' ? 'NO ANSWER' : 'REFUSED'}</span>
          <h2>{result.status === 'unreachable' ? 'The MCS service did not answer' : 'The desk refused this read'}</h2>
        </div>
        <span className="mcs-badge mcs-badge--refused">{result.code}</span>
      </header>
      <Fact label="Code" value={result.code} />
      <p className="mcs-prose mcs-refusal-reason">{result.reason}</p>
      {nearMatches.length > 0 && (
        <div className="mcs-near">
          <span>Real symbol names near this one</span>
          <div className="mcs-tags">
            {nearMatches.map((symbol) => (
              <button key={symbol} type="button" className="mcs-chip" data-mcs-symbol={symbol} onClick={() => onRetry(symbol)}>
                {symbol}
              </button>
            ))}
          </div>
          <small>Each chip retries the read at that symbol on {timeframe}.</small>
        </div>
      )}
      <p className="mcs-footnote">Nothing was refreshed. This panel is the service's own refusal, not a stale view.</p>
    </article>
  );
}

export default function McsDesk({
  client = liveMcsClient,
  initialState,
}: {
  client?: McsClient;
  initialState?: McsDeskState;
}) {
  const remembered = useMemo(() => readLastRead(), []);
  const [state, dispatch] = useReducer(
    mcsReducer,
    initialState ?? createDeskState(remembered?.symbol ?? DEFAULT_SYMBOL, remembered?.timeframe ?? DEFAULT_TIMEFRAME),
  );
  const [health, setHealth] = useState<McsHealth | null>(null);
  const [knownSymbols, setKnownSymbols] = useState<string[]>([]);
  const [notice, setNotice] = useState('');

  const run = useCallback(
    async (symbol: string, timeframe: McsTimeframe) => {
      const normalized = symbol.trim();
      if (!normalized) {
        setNotice('Enter a symbol name first.');
        return;
      }
      setNotice('');
      // A chip or a remembered symbol also becomes the box's value.
      dispatch({ type: 'symbol', symbol: normalized });
      dispatch({ type: 'reading' });
      const result = await loadView(client, normalized, timeframe);
      dispatch({ type: 'settle', result });
    },
    [client],
  );

  useEffect(() => {
    let alive = true;
    void client
      .health()
      .then((result) => {
        if (alive) setHealth(result);
      })
      .catch(() => {
        if (alive) setHealth({ reachable: false, state: 'unreachable' });
      });
    return () => {
      alive = false;
    };
  }, [client]);

  useEffect(() => {
    let alive = true;
    void client
      .symbols()
      .then((names) => {
        if (alive) setKnownSymbols(names);
      })
      .catch(() => {
        if (alive) setKnownSymbols([]);
      });
    return () => {
      alive = false;
    };
  }, [client]);

  useEffect(() => {
    if (state.status === 'idle') void run(state.symbol, state.timeframe);
    // Runs once for the initial symbol and timeframe.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const names = useMemo(() => mergeSymbolNames(knownSymbols, readRecentSymbols()), [knownSymbols]);
  const result = state.result;

  return (
    <div className="mcs-desk">
      <header className="mcs-head">
        <div>
          <span className="mcs-kicker">MARKET COGNITION SYSTEM</span>
          <h1>Read-only market view</h1>
          <p>One closed bar, explained from its own evidence. No probability of profit, no target, no order path.</p>
        </div>
        <div className="mcs-head-status">
          <span className="mcs-chip-static">READ-ONLY</span>
          <span className={health?.reachable ? 'mcs-health mcs-health--ok' : 'mcs-health'}>
            Cloud MCS · {healthLabel(health)}
          </span>
        </div>
      </header>

      <form
        className="mcs-controls"
        onSubmit={(event) => {
          event.preventDefault();
          void run(state.symbol, state.timeframe);
        }}
      >
        <label className="mcs-field">
          <span>Symbol</span>
          <input
            className="mcs-input"
            value={state.symbol}
            list="mcs-symbols"
            autoComplete="off"
            spellCheck={false}
            aria-label="Symbol"
            placeholder="BTCUSDm"
            onChange={(event) => dispatch({ type: 'symbol', symbol: event.target.value })}
          />
          <datalist id="mcs-symbols">
            {names.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </label>

        <div className="mcs-field">
          <span>Timeframe</span>
          <div className="mcs-timeframes" role="group" aria-label="Timeframe">
            {MCS_TIMEFRAMES.map((timeframe) => (
              <button
                key={timeframe}
                type="button"
                className={timeframe === state.timeframe ? 'mcs-timeframe mcs-timeframe--active' : 'mcs-timeframe'}
                aria-pressed={timeframe === state.timeframe}
                onClick={() => dispatch({ type: 'timeframe', timeframe })}
              >
                {timeframe}
              </button>
            ))}
          </div>
        </div>

        <button type="submit" className="mcs-primary" disabled={state.status === 'reading'}>
          {state.status === 'reading' ? 'Reading…' : 'Read view'}
        </button>
      </form>

      {notice && <p className="mcs-notice" role="status">{notice}</p>}

      {state.status === 'reading' && (
        <div className="mcs-result mcs-result--reading" role="status">
          <span className="mcs-kicker">READING</span>
          <p>
            Asking for one closed-bar view of {state.symbol} on {state.timeframe}. The previous answer stays below until
            this read settles.
          </p>
        </div>
      )}

      {result === null && state.status !== 'reading' && (
        <div className="mcs-result mcs-result--idle">
          <h2>No view yet</h2>
          <p>Enter a symbol, choose a timeframe and press Read view.</p>
        </div>
      )}

      {result?.status === 'view' && <ViewCard view={result.view} />}
      {result && result.status !== 'view' && (
        <RefusalCard result={result} timeframe={state.timeframe} onRetry={(symbol) => void run(symbol, state.timeframe)} />
      )}

      <p className="mcs-disclaimer">
        This desk reads the Market Cognition System and nothing else. It never places, changes or cancels an order, and
        it has no control that could.
      </p>
    </div>
  );
}
