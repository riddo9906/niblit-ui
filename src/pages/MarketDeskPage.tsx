import { useCallback, useEffect, useState } from 'react';
import { apiUrl, cloudUrl } from '../config/api';
import {
  marketApi,
  type CorrelationPayload,
  type EvaluationJob,
  type EvaluationResults,
  type GovernancePolicy,
  type MarketOverview,
  type MarketAccountStatus,
  type MarketPolicy,
  type Opportunity,
  type StrategyRecord,
} from '../services/marketApi';
import { useResource } from '../lib/useResource';
import { EmptyState, SectionHeader } from '../components/ui/States';
import { StatusDot } from '../components/ui/StatusDot';
import { cn } from '../lib/utils';
import GovernedExecutionPanel from '../components/GovernedExecutionPanel';

/**
 * Market Desk.
 *
 * Research, hypotheses, data provenance, orders and risk in one environment.
 * Nothing here is decorative: each control calls the engine and displays the
 * outcome it returned, including refusals.
 */

type Tab = 'overview' | 'hypotheses' | 'opportunities' | 'orders' | 'research' | 'governance';

const MODES: Array<MarketPolicy['execution_mode']> = ['observe', 'manual'];

export default function MarketDeskPage() {
  const [tab, setTab] = useState<Tab>('overview');
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [tradingMode, setTradingMode] = useState<'paper' | 'demo' | 'live'>('paper');
  const [mt5Verify, setMt5Verify] = useState<Record<string, any> | null>(null);
  const overview = useResource(() => marketApi.overview(), { intervalMs: 20000 });
  const account = useResource(() => marketApi.account(), { intervalMs: 20000 });

  const refreshMt5AndMode = useCallback(async () => {
    try {
      // Mode comes from Cloud, the only broker executor. Readiness and mode
      // are Cloud reads; the browser never holds the Cloud service token.
      const [mRes, aRes] = await Promise.all([
        fetch(cloudUrl('/trading/governed/mode')),
        fetch(apiUrl('/market/account'), { signal: AbortSignal.timeout(15000) }),
      ]);
      if (mRes.ok) {
        const m = await mRes.json();
        if (m.mode === 'paper' || m.mode === 'demo' || m.mode === 'live') setTradingMode(m.mode);
      }
      if (aRes.ok) {
        const a = await aRes.json();
        const mt5 = a?.mt5 ?? {};
        setMt5Verify({
          connected: Boolean(mt5.connected ?? a?.connected),
          account_mode: mt5.mode ?? a?.mode ?? 'unknown',
          equity: mt5.equity ?? a?.equity,
          currency: mt5.currency ?? a?.currency,
          error: mt5.error ?? a?.error,
        });
      }
    } catch {
      /* fail-soft: observation stays visible; governed control reports its own blocker */
    }
  }, []);

  useEffect(() => {
    void refreshMt5AndMode();
  }, [refreshMt5AndMode]);

  const switchTradingMode = useCallback(async (nextMode: 'paper' | 'demo' | 'live') => {
    if (nextMode === 'live' && typeof window !== 'undefined' && !window.confirm('Switch to LIVE trading mode? Orders still require explicit niblit-core approval and exclude 622748453.')) {
      return;
    }
    try {
      const r = await fetch(apiUrl('/api/trading/governed/mode'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode: nextMode, confirm_live: nextMode === 'live' }),
      });
      const d = await r.json();
      if (!r.ok) {
        const detail = d?.detail;
        throw new Error(
          typeof detail === 'string'
            ? detail
            : detail?.detail ?? detail?.code ?? `HTTP ${r.status}`,
        );
      }
      setTradingMode(d.mode);
      setFeedback({ kind: 'ok', text: `Trading mode switched to ${String(d.mode).toUpperCase()} (dispatched=false, 622748453 excluded)` });
    } catch (exc) {
      setFeedback({ kind: 'error', text: `Mode switch failed — ${exc instanceof Error ? exc.message : String(exc)}` });
    }
  }, []);

  const act = useCallback(async (label: string, work: () => Promise<unknown>) => {
    setFeedback({ kind: 'ok', text: `${label}…` });
    try {
      const result = await work();
      setFeedback({ kind: 'ok', text: `${label}: ${describe(result)}` });
      overview.reload();
    } catch (exc) {
      setFeedback({ kind: 'error', text: `${label} refused — ${exc instanceof Error ? exc.message : String(exc)}` });
    }
  }, [overview]);

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'overview', label: 'Overview' },
    { id: 'hypotheses', label: 'Hypotheses' },
    { id: 'opportunities', label: 'Opportunities' },
    { id: 'orders', label: 'Orders & positions' },
    { id: 'research', label: 'Research' },
    { id: 'governance', label: 'Risk & governance' },
  ];

  return (
    <div className="ops-page">
      <header className="ops-header">
        <div>
          <h1 className="ops-title">Market desk</h1>
          <p className="ops-sub">Data provenance, concurrent hypotheses, risk gating and supervised demo execution.</p>
        </div>
        <div className="md-account" style={{ flexWrap: 'wrap' }}>
          <StatusDot kind={(mt5Verify?.connected || (account.data ?? overview.data?.account)?.connected)
            ? ((mt5Verify?.account_mode ?? (account.data ?? overview.data?.account)?.mode) === 'demo' ? 'ok' : 'warn')
            : 'danger'} />
          <span>
            {mt5Verify?.connected
              ? `MT5 ${mt5Verify.account_mode ?? 'verified'} · equity ${mt5Verify.equity ?? '—'} ${mt5Verify.currency ?? ''}`
              : (account.data ?? overview.data?.account)?.connected
                ? `${(account.data ?? overview.data?.account)?.mode ?? 'account'} · equity ${(account.data ?? overview.data?.account)?.equity ?? '—'} ${(account.data ?? overview.data?.account)?.currency ?? ''}`
                : mt5Verify?.error ?? (account.data ?? overview.data?.account)?.error ?? account.error ?? 'terminal unavailable'}
          </span>
          <button type="button" className="ops-btn ops-btn--tiny" onClick={() => { account.reload(); void refreshMt5AndMode(); }} disabled={account.loading}>
            {account.loading ? 'Checking…' : 'Verify MT5'}
          </button>
          <span className="ops-tab__meta">Mode: {tradingMode.toUpperCase()}</span>
          {(['paper', 'demo', 'live'] as const).map((m) => (
            <button
              key={m}
              type="button"
              className={cn('ops-btn ops-btn--tiny', tradingMode === m && 'ops-tab--active')}
              onClick={() => void switchTradingMode(m)}
            >
              {m}
            </button>
          ))}
        </div>
      </header>

      {feedback && <div className={cn('ops-feedback', `ops-feedback--${feedback.kind}`)} role="status">{feedback.text}</div>}
      <GovernedExecutionPanel />
      {overview.error && <EmptyState kind="unavailable" title="Market engine unreachable" hint={overview.error} />}

      <nav className="ops-tabs" aria-label="Market desk sections">
        {tabs.map((entry) => (
          <button key={entry.id} type="button" className={cn('ops-tab', tab === entry.id && 'ops-tab--active')} onClick={() => setTab(entry.id)}>
            {entry.label}
          </button>
        ))}
      </nav>

      {tab === 'overview' && overview.data && (
        <OverviewTab
          data={overview.data}
          account={account.data}
          accountError={account.error}
          refreshAccount={account.reload}
          act={act}
        />
      )}
      {tab === 'hypotheses' && overview.data && <HypothesesTab strategies={overview.data.strategies} act={act} />}
      {tab === 'opportunities' && <OpportunitiesTab />}
      {tab === 'orders' && <OrdersTab />}
      {tab === 'research' && <ResearchTab act={act} />}
      {tab === 'governance' && <GovernanceTab act={act} />}
    </div>
  );
}

function describe(value: unknown): string {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of ['reason', 'detail', 'state', 'stopped', 'submitted']) {
      if (record[key] !== undefined && typeof record[key] !== 'object') return String(record[key]);
    }
    return 'completed';
  }
  return String(value);
}

type ActFn = (label: string, work: () => Promise<unknown>) => Promise<void>;

function OverviewTab({ data, account, accountError, refreshAccount, act }: {
  data: MarketOverview;
  account: MarketAccountStatus | null;
  accountError: string | null;
  refreshAccount: () => void;
  act: ActFn;
}) {
  const policy = data.policy;
  const perf = data.performance;
  const controls = account?.controls;
  return (
    <section className="md-overview">
      <div className="md-grid">
        <div className="md-card">
          <SectionHeader title="Account connection & controls" meta={account?.connected ? 'attached' : 'not connected'} />
          <dl className="md-kv">
            <div><dt>Core account state</dt><dd>{account?.connected ? 'Connected' : account?.error ?? accountError ?? 'unverified'}</dd></div>
            <div><dt>MT5 terminal</dt><dd>{account?.mt5?.connected ? 'Connected to existing terminal' : account?.mt5?.error ?? 'not verified'}</dd></div>
            <div><dt>MT5 environment</dt><dd>{account?.mt5?.mode ?? 'unverified'}</dd></div>
            <div><dt>MT5 balance / equity</dt><dd>{account?.mt5?.balance ?? '—'} / {account?.mt5?.equity ?? '—'} {account?.mt5?.currency ?? ''}</dd></div>
            <div><dt>MT5 free margin</dt><dd>{account?.mt5?.free_margin ?? '—'} {account?.mt5?.currency ?? ''}</dd></div>
            <div><dt>MT5 leverage</dt><dd>{account?.mt5?.leverage ? `1:${account.mt5.leverage}` : '—'}</dd></div>
            <div><dt>MT5 broker trade flag</dt><dd>{account?.mt5?.trade_allowed ? 'enabled (not an execution grant)' : 'disabled / unavailable'}</dd></div>
            <div><dt>MT5 positions</dt><dd>{account?.mt5?.positions_available ? 'available' : 'not enumerated — protected-position boundary'}</dd></div>
            <div><dt>Environment</dt><dd>{account?.mode ?? 'unverified'}</dd></div>
            <div><dt>Broker trade flag</dt><dd>{account?.trade_allowed ? 'enabled' : 'read-only / disabled'}</dd></div>
            <div><dt>Core control mode</dt><dd>{controls?.mode ?? 'unavailable'}</dd></div>
            <div><dt>Delivery transport</dt><dd>{controls?.delivery_authorized ? 'configured; Core approval still required' : 'not authorised'}</dd></div>
            <div><dt>Activation review</dt><dd>{controls?.activation_available ? 'available for review' : 'blocked'}</dd></div>
            <div><dt>Recovery</dt><dd>{controls?.recovery?.broker_reconciliation_required ? 'broker reconciliation required' : 'no unresolved state reported'}</dd></div>
          </dl>
          <p className="ops-hint">
            {controls?.delivery_blocker ?? accountError ?? 'Demo/live execution still requires a durable Core approval. This panel cannot grant execution.'}
          </p>
          <div className="md-actions">
            <button type="button" className="ops-btn ops-btn--small" onClick={refreshAccount} disabled={!account}>
              Refresh connection status
            </button>
          </div>
        </div>
        <div className="md-card">
          <SectionHeader title="Execution policy" meta="paper-first; observe is the default; demo/live requires Core approval" />
          <label className="md-field">
            <span>Mode</span>
            <select
              className="ops-select"
              value={policy.execution_mode}
              onChange={(event) => void act('Set execution mode', () => marketApi.updatePolicy({ execution_mode: event.target.value as MarketPolicy['execution_mode'] }))}
            >
              {policy.execution_mode === 'auto' && (
                <option value="auto" disabled>auto (blocked pending Core approval)</option>
              )}
              {MODES.map((mode) => (
                <option key={mode} value={mode}>
                  {mode}
                </option>
              ))}
            </select>
          </label>
          <label className="md-field">
            <span>Risk per trade %</span>
            <input
              className="md-input"
              type="number"
              step="0.05"
              min="0.05"
              max="5"
              defaultValue={policy.risk_per_trade_pct}
              onBlur={(event) => void act('Set risk per trade', () => marketApi.updatePolicy({ risk_per_trade_pct: Number(event.target.value) }))}
            />
          </label>
          <label className="md-field">
            <span>Max concurrent positions</span>
            <input
              className="md-input"
              type="number"
              min="0"
              max="20"
              defaultValue={policy.max_concurrent_positions}
              onBlur={(event) => void act('Set position limit', () => marketApi.updatePolicy({ max_concurrent_positions: Number(event.target.value) }))}
            />
          </label>
          <label className="md-field">
            <span>Min confidence</span>
            <input
              className="md-input"
              type="number"
              step="0.05"
              min="0"
              max="1"
              defaultValue={policy.min_confidence}
              onBlur={(event) => void act('Set confidence floor', () => marketApi.updatePolicy({ min_confidence: Number(event.target.value) }))}
            />
          </label>
          <label className="md-field">
            <span>Min risk / reward</span>
            <input
              className="md-input"
              type="number"
              step="0.1"
              min="0"
              max="10"
              defaultValue={policy.min_risk_reward}
              onBlur={(event) => void act('Set R:R floor', () => marketApi.updatePolicy({ min_risk_reward: Number(event.target.value) }))}
            />
          </label>
          <p className="ops-hint">Allowed symbols: {policy.allowed_symbols.join(', ')} · demo only: {String(policy.demo_only)}</p>
        </div>

        <div className="md-card">
          <SectionHeader title="Exposure" meta={`${data.exposure.open_positions} open · ${data.exposure.pending_orders} pending`} />
          <dl className="md-kv">
            <div><dt>Session</dt><dd>{data.session ? `${data.session.status} · ${data.session.ticks} ticks` : 'none'}</dd></div>
            <div><dt>Strategies by state</dt><dd>{Object.entries(data.exposure.per_strategy).map(([k, v]) => `${k}:${v}`).join(' · ') || 'flat'}</dd></div>
            <div><dt>Broker positions</dt><dd>{data.broker_positions.available ? String(data.broker_positions.positions?.length ?? 0) : data.broker_positions.error ?? 'unavailable'}</dd></div>
            <div><dt>Daily loss guard</dt><dd>max {policy.max_daily_loss_pct}% of equity</dd></div>
          </dl>
          <div className="md-actions">
            <button
              type="button"
              className="ops-btn ops-btn--small"
              disabled
              title="MT5 session workers still use a position snapshot; blocked until the protected-ticket-safe observer is implemented."
            >
              Start session unavailable
            </button>
            <button type="button" className="ops-btn ops-btn--small" onClick={() => void act('Stop session', () => marketApi.stopSession())}>
              Stop session
            </button>
            <button
              type="button"
              className="ops-btn ops-btn--small"
              disabled
              title="MT5 reconciliation enumerates broker positions; blocked while the protected-position boundary is active."
            >
              Reconcile unavailable
            </button>
          </div>
        </div>

        <div className="md-card">
          <SectionHeader title="Performance" meta="closed trades only" />
          <div className="md-stats">
            <div className="md-stat"><span className="md-stat__value">{perf.closed_trades}</span><span className="md-stat__label">closed</span></div>
            <div className="md-stat"><span className="md-stat__value">{perf.win_rate === null ? '—' : `${Math.round(perf.win_rate * 100)}%`}</span><span className="md-stat__label">win rate</span></div>
            <div className="md-stat"><span className="md-stat__value">{perf.net_pnl.toFixed(2)}</span><span className="md-stat__label">net P&amp;L</span></div>
            <div className="md-stat"><span className="md-stat__value">{perf.profit_factor ?? '—'}</span><span className="md-stat__label">profit factor</span></div>
            <div className="md-stat"><span className="md-stat__value">{perf.signals_generated}</span><span className="md-stat__label">signals</span></div>
            <div className="md-stat"><span className="md-stat__value">{perf.evaluations}</span><span className="md-stat__label">evaluations</span></div>
          </div>
          <p className="ops-hint">{perf.note}</p>
        </div>
      </div>
    </section>
  );
}

function HypothesesTab({ strategies, act }: { strategies: StrategyRecord[]; act: ActFn }) {
  return (
    <section className="md-hypotheses">
      <SectionHeader title="Concurrent hypotheses" meta={`${strategies.filter((s) => s.status === 'active').length} active`} />
      <div className="md-cards">
        {strategies.map((strategy) => (
          <article key={strategy.strategy_id} className="md-hyp">
            <header className="md-hyp__head">
              <span className="md-hyp__name">{strategy.name}</span>
              <StatusDot kind={strategy.status === 'active' ? 'ok' : 'idle'} label={strategy.status} />
            </header>
            <p className="md-hyp__thesis">{strategy.definition.thesis}</p>
            <dl className="md-kv">
              <div><dt>Instruments</dt><dd>{strategy.instruments.join(', ')}</dd></div>
              <div><dt>Timeframe</dt><dd>{strategy.definition.expected_holding_period}</dd></div>
              <div><dt>Risk budget</dt><dd>{strategy.risk_budget_pct}% per trade</dd></div>
              <div><dt>Stop / target</dt><dd>{strategy.definition.stop_loss_method} → {strategy.definition.take_profit_method}</dd></div>
              <div><dt>Version</dt><dd>{strategy.version} ({strategy.versions_recorded} recorded)</dd></div>
              <div><dt>Latest</dt><dd>{strategy.latest_evaluation ? `${strategy.latest_evaluation.state} @ ${strategy.latest_evaluation.confidence}` : 'not evaluated'}</dd></div>
              <div><dt>Realised</dt><dd>{strategy.performance.closed_trades} trades · {strategy.performance.realised_pnl}</dd></div>
            </dl>
            <div className="md-actions">
              <button
                type="button"
                className="ops-btn ops-btn--tiny"
                disabled={strategy.status !== 'active'}
                onClick={() => void act('Suspend', () => marketApi.patchStrategy(strategy.strategy_id, { status: 'suspended' }))}
              >
                {strategy.status === 'active' ? 'Suspend' : 'Resume'}
              </button>
              <button
                type="button"
                className="ops-btn ops-btn--tiny"
                disabled={!strategy.execution_enabled}
                title="Enabling strategy execution requires a separate Core approval workflow."
                onClick={() => void act('Disallow execution', () => marketApi.patchStrategy(strategy.strategy_id, { execution_enabled: false }))}
              >
                {strategy.execution_enabled ? 'Disallow execution' : 'Enable unavailable'}
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

function OpportunitiesTab() {
  const [source, setSource] = useState('mt5');
  const [result, setResult] = useState<{ opportunities: Opportunity[]; errors: Array<{ symbol: string; error: string }> } | null>(null);
  const [busy, setBusy] = useState(false);

  async function observe() {
    setBusy(true);
    try {
      const payload = await marketApi.observe(source, []);
      setResult({ opportunities: payload.opportunities, errors: payload.errors });
    } catch (exc) {
      setResult({ opportunities: [], errors: [{ symbol: '*', error: exc instanceof Error ? exc.message : String(exc) }] });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section>
      <SectionHeader title="Observation" meta="each evaluation states why it did or did not qualify" />
      <div className="md-actions">
        <select className="ops-select" value={source} onChange={(event) => setSource(event.target.value)}>
          <option value="mt5">live terminal</option>
          <option value="recorded">recorded bars</option>
          <option value="simulated">simulated (no execution)</option>
        </select>
        <button type="button" className="ops-btn ops-btn--small" onClick={() => void observe()} disabled={busy}>
          {busy ? 'Observing…' : 'Run observation'}
        </button>
      </div>

      {result?.errors.length ? (
        <ul className="md-errors">
          {result.errors.map((error) => (
            <li key={error.symbol}>
              <strong>{error.symbol}</strong> {error.error}
            </li>
          ))}
        </ul>
      ) : null}

      {result && (
        <div className="md-table">
          <div className="md-row md-row--head">
            <span>Score</span><span>Strategy</span><span>Symbol</span><span>Side</span><span>Entry</span><span>SL</span><span>TP</span><span>Conf</span><span>Eligibility</span><span />
          </div>
          {result.opportunities.map((opportunity) => (
            <div key={opportunity.signal_id} className="md-row">
              <span>{opportunity.score}</span>
              <span title={opportunity.strategy_id}>{opportunity.strategy_id.replace('h-', '')}</span>
              <span>{opportunity.symbol}</span>
              <span className={opportunity.side === 'buy' ? 'md-long' : 'md-short'}>{opportunity.side}</span>
              <span>{opportunity.entry}</span>
              <span>{opportunity.stop_loss}</span>
              <span>{opportunity.take_profit}</span>
              <span>{opportunity.confidence}</span>
              <span title={opportunity.reasons.join(' · ')}>{opportunity.eligibility_reason}</span>
              <span>
                <button
                  type="button"
                  className="ops-btn ops-btn--tiny"
                  disabled
                  title="MT5 proposal preflight is blocked until a protected-ticket-safe position projection is available."
                >
                  Execution unavailable
                </button>
              </span>
            </div>
          ))}
          {!result.opportunities.length && <EmptyState title="No signals" hint="This pass produced no qualifying signal; the evaluation log has the reasoning." />}
        </div>
      )}
    </section>
  );
}

function OrdersTab() {
  const orders = useResource(() => marketApi.orders(), { intervalMs: 15000 });
  const positions = useResource(() => marketApi.positions(), { intervalMs: 15000 });

  return (
    <section>
      <SectionHeader title="Orders" meta={orders.data ? `${orders.data.orders.length}` : undefined} />
      {orders.data && (
        <div className="md-table">
          <div className="md-row md-row--head">
            <span>State</span><span>Strategy</span><span>Symbol</span><span>Side</span><span>Volume</span><span>Fill</span><span>Ticket</span><span>Created</span>
          </div>
          {orders.data.orders.map((order) => (
            <div key={order.order_id} className="md-row">
              <span className={cn('ops-status', `ops-status--${order.state === 'filled' ? 'implemented' : order.state === 'rejected' ? 'missing' : 'partial'}`)}>{order.state}</span>
              <span>{order.strategy_id.replace('h-', '')}</span>
              <span>{order.symbol}</span>
              <span>{order.side}</span>
              <span>{order.volume}</span>
              <span>{order.fill_price ?? '—'}</span>
              <span>{order.broker_ticket ?? '—'}</span>
              <span>{order.created_at}</span>
            </div>
          ))}
          {!orders.data.orders.length && <EmptyState title="No orders" hint="Orders appear here only after the engine submits to the broker." />}
        </div>
      )}

      <SectionHeader title="Positions" meta={positions.data ? `${positions.data.positions.length}` : undefined} />
      {positions.data && (
        <div className="md-table">
          <div className="md-row md-row--head">
            <span>State</span><span>Strategy</span><span>Symbol</span><span>Side</span><span>Volume</span><span>Entry</span><span>SL</span><span>TP</span><span>P&amp;L</span><span />
          </div>
          {positions.data.positions.map((position) => (
            <div key={position.position_id} className="md-row">
              <span>{position.state}</span>
              <span>{position.strategy_id.replace('h-', '')}</span>
              <span>{position.symbol}</span>
              <span>{position.side}</span>
              <span>{position.volume}</span>
              <span>{position.entry_price}</span>
              <span>{position.stop_loss ?? '—'}</span>
              <span>{position.take_profit ?? '—'}</span>
              <span>{position.realised_pnl ?? '—'}</span>
              <span>
                {position.state === 'open' && (
                  <button
                    type="button"
                    className="ops-btn ops-btn--tiny"
                    disabled
                    title="MT5 position close proposals are blocked while protected-ticket-safe reconciliation is unavailable."
                  >
                    Close unavailable
                  </button>
                )}
              </span>
            </div>
          ))}
          {!positions.data.positions.length && <EmptyState title="No positions recorded" />}
        </div>
      )}
    </section>
  );
}

function ResearchTab({ act }: { act: ActFn }) {
  const [symbol, setSymbol] = useState('BTCUSDm');
  const [source, setSource] = useState('recorded');
  const [split, setSplit] = useState('full');
  const [job, setJob] = useState<EvaluationJob | null>(null);
  const [results, setResults] = useState<EvaluationResults | null>(null);
  const [correlation, setCorrelation] = useState<CorrelationPayload | null>(null);
  const [pollError, setPollError] = useState<string | null>(null);

  const jobId = job?.job_id;
  const terminal = job?.terminal ?? false;

  useEffect(() => {
    if (!jobId || terminal) return;
    let cancelled = false;
    const timer = setInterval(() => {
      void (async () => {
        try {
          const next = await marketApi.evaluation(jobId);
          if (cancelled) return;
          setJob(next);
          setPollError(null);
          if (next.state === 'completed') {
            setResults(await marketApi.evaluationResults(next.job_id));
          }
        } catch (exc) {
          if (!cancelled) setPollError(exc instanceof Error ? exc.message : String(exc));
        }
      })();
    }, 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [jobId, terminal]);

  async function submit() {
    setResults(null);
    await act('Backtest submitted', async () => {
      const submission = await marketApi.backtest({ symbol, source, bar_count: 500, split });
      const initial = await marketApi.evaluation(submission.job_id);
      setJob(initial);
      return { reason: `${submission.state} · ${submission.dataset_sha256.slice(0, 12)}`, job_id: submission.job_id };
    });
  }

  async function loadCorrelation() {
    await act('Correlation', async () => {
      const payload = await marketApi.correlation({ source, timeframe: '1d' });
      setCorrelation(payload);
      return { reason: `${payload.instruments.length} instruments · ${payload.observations} observations · ${payload.data_status}` };
    });
  }

  const metrics = results?.result.metrics;

  return (
    <section>
      <SectionHeader title="Historical evaluation" meta="signal on a closed bar, fill at the next open, stop assumed first on ambiguity" />
      <div className="md-actions">
        <input className="md-input" value={symbol} onChange={(event) => setSymbol(event.target.value)} aria-label="Symbol" />
        <select className="ops-select" value={source} onChange={(event) => setSource(event.target.value)}>
          <option value="recorded">recorded</option>
          <option value="mt5">live terminal</option>
          <option value="simulated">simulated (unavailable)</option>
        </select>
        <select className="ops-select" value={split} onChange={(event) => setSplit(event.target.value)} aria-label="Dataset split">
          <option value="full">full series</option>
          <option value="development">development</option>
          <option value="validation">validation</option>
          <option value="holdout">holdout</option>
        </select>
        <button type="button" className="ops-btn ops-btn--small" onClick={() => void submit()}>
          Submit evaluation
        </button>
        <button type="button" className="ops-btn ops-btn--small" onClick={() => void loadCorrelation()}>
          Correlation
        </button>
      </div>

      {job && (
        <div className="md-card">
          <SectionHeader title="Evaluation job" meta={`${job.job_id} · ${job.symbol} ${job.timeframe} · ${job.split}`} />
          <dl className="md-kv">
            <div><dt>State</dt><dd>{job.state}{job.terminal ? '' : ` · ${Math.round(job.progress * 100)}%`}</dd></div>
            <div><dt>Dataset</dt><dd>{job.dataset_sha256 ? job.dataset_sha256.slice(0, 24) : '—'}</dd></div>
            <div><dt>Lean</dt><dd>{results?.result.algorithm_versions ? Object.keys(results.result.algorithm_versions).length + ' algorithms recorded' : 'pending'}</dd></div>
            {job.error && <div><dt>Error</dt><dd>{job.error}</dd></div>}
          </dl>
          <div className="md-actions">
            {!job.terminal && (
              <button
                type="button"
                className="ops-btn ops-btn--tiny"
                onClick={() => void act('Cancel', () => marketApi.cancelEvaluation(job.job_id)).then(async () => setJob(await marketApi.evaluation(job.job_id)))}
              >
                Cancel
              </button>
            )}
            {job.terminal && (
              <button type="button" className="ops-btn ops-btn--tiny" onClick={() => void act('Refresh results', async () => {
                const payload = await marketApi.evaluationResults(job.job_id);
                setResults(payload);
                return { reason: 'loaded' };
              })}>
                Load results
              </button>
            )}
          </div>
          {pollError && <p className="ops-hint">poll failed — {pollError}</p>}
        </div>
      )}

      {metrics && results && (
        <>
          <SectionHeader title="Results" meta={`result ${results.result_sha256.slice(0, 16)} · ${results.result.dataset.bars} bars · ${results.result.split.name}`} />
          <div className="md-stats">
            <div className="md-stat"><span className="md-stat__value">{metrics.trades}</span><span className="md-stat__label">trades</span></div>
            <div className="md-stat"><span className="md-stat__value">{metrics.net_profit.toFixed(2)}</span><span className="md-stat__label">net</span></div>
            <div className="md-stat"><span className="md-stat__value">{metrics.win_rate === null ? '—' : `${Math.round(metrics.win_rate * 100)}%`}</span><span className="md-stat__label">win rate</span></div>
            <div className="md-stat"><span className="md-stat__value">{metrics.profit_factor === null ? '—' : metrics.profit_factor.toFixed(2)}</span><span className="md-stat__label">profit factor</span></div>
            <div className="md-stat"><span className="md-stat__value">{metrics.max_drawdown_pct === null ? '—' : `${(metrics.max_drawdown_pct * 100).toFixed(2)}%`}</span><span className="md-stat__label">max DD</span></div>
            <div className="md-stat"><span className="md-stat__value">{metrics.sharpe_per_trade === null ? '—' : metrics.sharpe_per_trade.toFixed(2)}</span><span className="md-stat__label">R/trade Sharpe</span></div>
          </div>
          <ul className="md-errors">
            {results.result.limitations.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </>
      )}

      {correlation && (
        <div className="md-card">
          <SectionHeader title="Correlation" meta={`${correlation.estimator} · ${correlation.observations} observations · ${correlation.data_status}`} />
          <div className="md-table">
            <div className="md-row md-row--head">
              <span />
              {correlation.instruments.map((instrument) => (
                <span key={instrument}>{instrument}</span>
              ))}
            </div>
            {correlation.instruments.map((instrument, row) => (
              <div key={instrument} className="md-row">
                <span>{instrument}</span>
                {correlation.instruments.map((column, index) => (
                  <span key={column}>{correlation.matrix[row][index].toFixed(3)}</span>
                ))}
              </div>
            ))}
          </div>
          {correlation.failures.length > 0 && (
            <ul className="md-errors">
              {correlation.failures.map((failure) => (
                <li key={failure.symbol}><strong>{failure.symbol}</strong> {failure.error}</li>
              ))}
            </ul>
          )}
          <p className="ops-hint">{correlation.return_convention} · {correlation.limitations.join(' · ')}</p>
        </div>
      )}
    </section>
  );
}

function GovernanceTab({ act }: { act: ActFn }) {
  const policies = useResource(() => marketApi.policies(), { intervalMs: 20000 });
  const [policyId, setPolicyId] = useState('portfolio-risk-policy');
  const [owner, setOwner] = useState('risk-owner');
  const [rules, setRules] = useState('{"max_position_notional": 10000, "max_portfolio_drawdown": 0.05}');

  async function create() {
    await act('Policy created', async () => {
      const parsed = JSON.parse(rules) as Record<string, unknown>;
      const created = await marketApi.createPolicy({ policy_id: policyId, owner, scope: { environment: 'demo' }, rules: parsed });
      policies.reload();
      return created;
    });
  }

  return (
    <section>
      <SectionHeader title="Policy lifecycle" meta="append-only transitions; a revoked policy is terminal" />
      {policies.error && <EmptyState kind="unavailable" title="Governance store unreachable" hint={policies.error} />}
      <div className="md-actions">
        <input className="md-input" value={policyId} onChange={(event) => setPolicyId(event.target.value)} aria-label="Policy id" />
        <input className="md-input" value={owner} onChange={(event) => setOwner(event.target.value)} aria-label="Policy owner" />
        <button type="button" className="ops-btn ops-btn--small" onClick={() => void create()}>
          Create draft
        </button>
      </div>
      <textarea className="md-input" rows={3} value={rules} onChange={(event) => setRules(event.target.value)} aria-label="Policy rules JSON" />

      {policies.data && !policies.data.policies.length && (
        <EmptyState title="No policies" hint="Create a draft, then validate, approve and activate it." />
      )}
      {policies.data?.policies.map((policy: GovernancePolicy) => (
        <article key={policy.policy_id} className="md-card">
          <SectionHeader title={policy.policy_id} meta={`${policy.status} · v${policy.version} · owner ${policy.owner}${policy.approved_by ? ` · approved by ${policy.approved_by}` : ''}`} />
          <pre className="ops-json">{JSON.stringify(policy.rules, null, 2)}</pre>
          <div className="md-actions">
            {policy.allowed_transitions.map((state) => (
              <button
                key={state}
                type="button"
                className="ops-btn ops-btn--tiny"
                onClick={() => void act(`Transition to ${state}`, () => marketApi.transitionPolicy(policy.policy_id, state)).then(() => policies.reload())}
              >
                {state}
              </button>
            ))}
            {!policy.allowed_transitions.length && <span className="ops-hint">terminal state; create a new policy to change the rules</span>}
          </div>
        </article>
      ))}
    </section>
  );
}

