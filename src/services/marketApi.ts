import { apiUrl, cloudUrl } from '../config/api';

/** Typed client for the Niblit market intelligence surface. */

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (!response.ok) {
    const record = (payload ?? {}) as Record<string, unknown>;
    const detail = record.detail;
    const message = typeof detail === 'string' ? detail : detail ? JSON.stringify(detail) : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload as T;
}

export interface MarketPolicy {
  execution_mode: 'observe' | 'manual' | 'auto';
  demo_only: boolean;
  max_concurrent_strategies: number;
  max_concurrent_positions: number;
  max_pending_orders: number;
  risk_per_trade_pct: number;
  max_daily_loss_pct: number;
  max_portfolio_exposure_pct: number;
  min_confidence: number;
  min_risk_reward: number;
  allowed_symbols: string[];
  allowed_sides: string[];
  monitor_seconds: number;
  observation_interval_seconds: number;
}

export interface SignalPayload {
  signal_id: string;
  strategy_id: string;
  symbol: string;
  timeframe: string;
  side: 'buy' | 'sell';
  entry: number;
  stop_loss: number;
  take_profit: number;
  risk_reward: number | null;
  confidence: number;
  reasons: string[];
  invalidation: string[];
  created_at: string;
}

export interface Opportunity extends SignalPayload {
  score: number;
  eligible: boolean;
  eligibility_reason: string;
}

export interface StrategyRecord {
  strategy_id: string;
  name: string;
  status: string;
  version: string;
  versions_recorded: number;
  risk_budget_pct: number;
  execution_enabled: boolean;
  instruments: string[];
  definition: {
    thesis: string;
    expects: string[];
    entry_rules: string[];
    exit_rules: string[];
    invalidation_rules: string[];
    stop_loss_method: string;
    take_profit_method: string;
    position_sizing_method: string;
    expected_holding_period: string;
  };
  latest_evaluation: { state: string; confidence: number; at: string } | null;
  performance: { closed_trades: number; realised_pnl: number };
}

export interface EvaluationRow {
  at: string;
  strategy_id: string;
  symbol: string;
  state: string;
  confidence: number;
  detail: {
    reasoning: string[];
    signal?: SignalPayload | null;
    features?: Record<string, unknown>;
  };
}

export interface OrderRow {
  order_id: string;
  client_order_id: string;
  strategy_id: string;
  symbol: string;
  side: string;
  volume: number;
  requested_price: number | null;
  stop_loss: number | null;
  take_profit: number | null;
  state: string;
  broker_ticket: number | null;
  fill_price: number | null;
  rejection_reason: string | null;
  created_at: string;
}

export interface PositionRow {
  position_id: string;
  order_id: string;
  strategy_id: string;
  symbol: string;
  side: string;
  volume: number;
  entry_price: number;
  stop_loss: number | null;
  take_profit: number | null;
  broker_ticket: number | null;
  state: string;
  opened_at: string;
  closed_at: string | null;
  close_price: number | null;
  realised_pnl: number | null;
}

export interface MarketOverview {
  account: { connected: boolean; mode?: string; equity?: number; balance?: number; currency?: string; trade_allowed?: boolean; error?: string | null };
  policy: MarketPolicy;
  exposure: { open_positions: number; pending_orders: number; per_strategy: Record<string, number>; per_symbol: Record<string, number> };
  performance: {
    closed_trades: number;
    wins: number;
    losses: number;
    win_rate: number | null;
    net_pnl: number;
    profit_factor: number | null;
    signals_generated: number;
    evaluations: number;
    order_states: Record<string, number>;
    note: string;
  };
  session: { session_id: string; started_at: string; status: string; ticks: number; evaluations: number; signals: number; orders: number; running: boolean } | null;
  broker_positions: { available: boolean; positions?: Array<Record<string, unknown>>; error?: string };
  strategies: StrategyRecord[];
}

export interface MarketAccountStatus {
  connected: boolean;
  mode?: string | null;
  equity?: number | null;
  balance?: number | null;
  currency?: string | null;
  trade_allowed?: boolean;
  error?: string | null;
  source?: string;
  mt5?: {
    connected: boolean;
    available?: boolean;
    mode?: string;
    currency?: string;
    balance?: number | null;
    equity?: number | null;
    margin?: number | null;
    free_margin?: number | null;
    leverage?: number | null;
    trade_allowed?: boolean;
    terminal_build?: number | null;
    positions_available?: false;
    positions_reason?: string;
    error?: string;
    observed_at?: number;
  };
  controls?: {
    mode?: string;
    review_available?: boolean;
    activation_available?: boolean;
    delivery_authorized?: boolean;
    delivery_blocker?: string | null;
    funded_execution_available?: boolean;
    recovery?: {
      activation_ready?: boolean;
      broker_reconciliation_required?: boolean;
      activation_blockers?: string[];
    };
  };
}

export interface CorrelationPayload {
  data_status: 'available' | 'partial';
  source: string;
  timeframe: string;
  instruments: string[];
  matrix: number[][];
  observations: number;
  estimator: string;
  return_convention: string;
  provenance: Record<string, { bars: number; source: string; last_timestamp: number }>;
  failures: Array<{ symbol: string; error: string }>;
  limitations: string[];
}

export interface EvaluationSubmission {
  job_id: string;
  state: string;
  symbol: string;
  split: string;
  bars: number;
  dataset_sha256: string;
  status_url: string;
}

export interface EvaluationEvent {
  seq: number;
  from_state: string | null;
  to_state: string;
  detail: Record<string, unknown> | null;
  at: number;
}

export interface EvaluationJob {
  job_id: string;
  state: string;
  symbol: string;
  timeframe: string;
  split: string;
  dataset_sha256: string;
  progress: number;
  created_at: number;
  updated_at: number;
  started_at: number | null;
  finished_at: number | null;
  error: string | null;
  terminal: boolean;
  configuration: Record<string, unknown>;
  events?: EvaluationEvent[];
}

export interface EvaluationMetrics {
  trades: number;
  net_profit: number;
  win_rate: number | null;
  profit_factor: number | null;
  expectancy: number | null;
  average_r_multiple: number | null;
  sharpe_per_trade: number | null;
  max_drawdown: number;
  max_drawdown_pct: number;
  return_on_risk: number | null;
  final_equity: number | null;
}

export interface EvaluationResults {
  job_id: string;
  result_sha256: string;
  dataset_sha256: string;
  finished_at: number | null;
  result: {
    symbol: string;
    timeframe: string;
    dataset: { dataset_id: string; bars: number; sha256: string; start_timestamp: number; end_timestamp: number };
    parent_dataset: { dataset_id: string; bars: number; sha256: string };
    split: { name: string; bars: number; start_index: number; end_index: number };
    configuration: Record<string, unknown>;
    trades: Array<Record<string, unknown>>;
    metrics: EvaluationMetrics;
    assumptions: Record<string, string>;
    limitations: string[];
    algorithm_versions: Record<string, string>;
  };
}

export interface GovernancePolicy {
  policy_id: string;
  version: string;
  status: string;
  owner: string;
  scope: Record<string, unknown>;
  rules: Record<string, unknown>;
  approved_by: string | null;
  revision: number;
  allowed_transitions: string[];
  created_at: number;
  updated_at: number;
}

/** Governed control surface. Mode and readiness reads come from Cloud
 * directly; the browser never holds the Cloud service token. */
export interface GovernedMode {
  mode: 'paper' | 'demo' | 'live';
  persisted?: boolean;
  backend_default: string;
  dispatched: boolean;
  excluded_position_id: string;
  capabilities?: Record<string, { available: boolean; blocker?: string | null; issues?: string[] }>;
  proxied_by?: string;
}

export interface GovernedApproval {
  approval_id: string;
  environment: string;
  expires_at: string;
  single_use: boolean;
  binding_digest: string;
  dispatched: boolean;
  excluded_position_id: string;
}

export interface GovernedDispatch {
  dispatched: boolean;
  backend_default: string;
  excluded_position_id: string;
  broker_result?: Record<string, unknown>;
  receipt?: Record<string, unknown>;
}

async function cloudRequest<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(cloudUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (!response.ok) {
    const record = (payload ?? {}) as Record<string, unknown>;
    const detail = record.detail;
    const message = typeof detail === 'string' ? detail : detail ? JSON.stringify(detail) : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload as T;
}

export const governedApi = {
  // Cloud is the executor: mode and readiness are read from Cloud, not Core.
  mode: () => cloudRequest<GovernedMode>('/trading/governed/mode'),
  readiness: () => cloudRequest<Record<string, unknown>>('/trading/governed/readiness'),
  setMode: (mode: GovernedMode['mode'], confirmLive = false) =>
    request<GovernedMode>('/api/trading/governed/mode', {
      method: 'POST',
      body: JSON.stringify({ mode, confirm_live: confirmLive }),
    }),
  approval: (orderRequest: Record<string, unknown>) =>
    request<GovernedApproval>('/api/trading/governed/approval', {
      method: 'POST',
      body: JSON.stringify({ environment: 'demo', order_request: orderRequest }),
    }),
  dispatch: (approvalId: string, orderRequest: Record<string, unknown>) =>
    request<GovernedDispatch>('/api/trading/governed/dispatch', {
      method: 'POST',
      body: JSON.stringify({ environment: 'demo', approval_id: approvalId, order_request: orderRequest }),
    }),
};

export const marketApi = {
  overview: () => request<MarketOverview>('/market/overview'),
  backtest: (body: { symbol: string; source: string; timeframe?: string; bar_count?: number; split?: string }) =>
    request<EvaluationSubmission>('/market/backtest', { method: 'POST', body: JSON.stringify(body) }),
  evaluation: (jobId: string) => request<EvaluationJob>(`/market/evaluations/${encodeURIComponent(jobId)}`),
  evaluationResults: (jobId: string) =>
    request<EvaluationResults>(`/market/evaluations/${encodeURIComponent(jobId)}/results`),
  cancelEvaluation: (jobId: string) =>
    request<EvaluationJob>(`/market/evaluations/${encodeURIComponent(jobId)}/cancel`, { method: 'POST' }),
  evaluations: () => request<{ evaluations: EvaluationJob[] }>('/market/evaluations'),
  correlation: (query: { source?: string; timeframe?: string; symbols?: string[] }) => {
    const params = new URLSearchParams();
    if (query.source) params.set('source', query.source);
    if (query.timeframe) params.set('timeframe', query.timeframe);
    if (query.symbols?.length) params.set('symbols', query.symbols.join(','));
    return request<CorrelationPayload>(`/market/correlation?${params.toString()}`);
  },
  policies: () => request<{ policies: GovernancePolicy[] }>('/market/policies'),
  policyHistory: (policyId: string) =>
    request<{ policy_id: string; transitions: Array<Record<string, unknown>> }>(
      `/market/policies/${encodeURIComponent(policyId)}/history`,
    ),
  createPolicy: (body: { policy_id: string; owner: string; scope: Record<string, unknown>; rules: Record<string, unknown> }) =>
    request<GovernancePolicy>('/market/policies', { method: 'POST', body: JSON.stringify(body) }),
  transitionPolicy: (policyId: string, toState: string, reason?: string) =>
    request<GovernancePolicy>(`/market/policies/${encodeURIComponent(policyId)}/transitions`, {
      method: 'POST',
      body: JSON.stringify({ to_state: toState, reason: reason ?? null }),
    }),
  policy: () => request<MarketPolicy>('/market/policy'),
  updatePolicy: (patch: Partial<MarketPolicy>) => request<MarketPolicy>('/market/policy', { method: 'PUT', body: JSON.stringify(patch) }),
  strategies: () => request<{ strategies: StrategyRecord[] }>('/market/strategies'),
  patchStrategy: (id: string, patch: Record<string, unknown>) =>
    request<StrategyRecord>(`/market/strategies/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  observe: (source: string, symbols: string[]) =>
    request<{ evaluations: EvaluationRow[]; opportunities: Opportunity[]; errors: Array<{ symbol: string; error: string }>; data_quality: Record<string, unknown> }>(
      '/market/observe',
      { method: 'POST', body: JSON.stringify({ source, symbols }) },
    ),
  tick: () => request<{ opportunities: Opportunity[]; errors: Array<{ symbol: string; error: string }> }>('/market/tick', { method: 'POST' }),
  execute: (signal: SignalPayload, confirm: boolean) =>
    request<{ submitted: boolean; order: OrderRow; broker: Record<string, unknown> }>('/market/execute', {
      method: 'POST',
      body: JSON.stringify({ signal, confirm }),
    }),
  orders: () => request<{ orders: OrderRow[] }>('/market/orders'),
  positions: () => request<{ positions: PositionRow[]; broker: { available: boolean; positions?: Array<Record<string, unknown>> } }>('/market/positions'),
  closePosition: (id: string, volume?: number) =>
    request<Record<string, unknown>>(`/market/positions/${encodeURIComponent(id)}/close`, { method: 'POST', body: JSON.stringify({ volume: volume ?? null }) }),
  modifyPosition: (id: string, stopLoss: number | null, takeProfit: number | null) =>
    request<Record<string, unknown>>(`/market/positions/${encodeURIComponent(id)}/modify`, {
      method: 'POST',
      body: JSON.stringify({ stop_loss: stopLoss, take_profit: takeProfit }),
    }),
  reconcile: () => request<Record<string, unknown>>('/market/reconcile', { method: 'POST' }),
  history: () => request<{ evaluations: EvaluationRow[]; orders: OrderRow[]; positions: PositionRow[] }>('/market/history'),
  startSession: () => request<Record<string, unknown>>('/market/session/start', { method: 'POST', body: JSON.stringify({}) }),
  stopSession: () => request<Record<string, unknown>>('/market/session/stop', { method: 'POST' }),
  account: () => request<MarketAccountStatus>('/market/account'),
};
