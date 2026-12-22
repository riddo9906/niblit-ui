import { apiUrl } from '../config/api';

/** Typed client for Core's Browser Workspace coordination routes. */

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(120000),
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
    const detail = record.detail ?? record.error;
    throw new Error(typeof detail === 'string' ? detail : `HTTP ${response.status}`);
  }
  return payload as T;
}

export interface BrowserTab {
  tab_id: string;
  session_id: string;
  title: string;
  url: string;
  requested_url?: string;
  state: 'creating' | 'loading' | 'ready' | 'error' | 'closed';
  active: boolean;
  secure?: boolean;
  loading?: boolean;
  error?: string | null;
  created_at: string;
  history?: string[];
}

export interface BrowserSession {
  contract: string;
  session_id: string;
  profile: string;
  label: string;
  active_tab_id: string | null;
  tabs: BrowserTab[];
  tab_count: number;
  events: Array<{ event: string; at: string; sequence: number; data?: Record<string, unknown> }>;
}

export interface InspectionRecord {
  request_id: string;
  tab_id: string;
  url: string;
  title: string;
  selected_text: string;
  main_text_available: boolean;
  main_text_chars: number;
  main_text_sha256: string;
  selected_text_sha256: string;
  interactive?: Array<{ tag: string; role?: string; type?: string; text: string; selector: string; href?: string }>;
  flash?: Array<{ url: string; kind: string; title?: string }>;
  captured_at: string;
  trust: string;
}

export interface MemoryProposal {
  proposal_id: string;
  source_url: string;
  page_title: string;
  quote: string;
  quote_sha256: string;
  epistemic: { classification: string; limitations: string[] };
  review_required: boolean;
}

export interface ResearchSummary {
  research_id: string;
  status: string;
  result?: {
    status: string;
    sources: Array<{ url: string; status: string; sha256?: string }>;
    documents: Array<{ passage_count?: number }>;
    claims: Array<{ claim_id: string; text: string; verification_status: string }>;
    citations: Array<{ resolved: boolean }>;
    synthesis?: { summary: string; method: string; limitations: string[] };
    provenance?: { trace_id?: string | null; duration_ms?: number };
    retrieval?: { requested_mode: string; executed_mode: string; degraded: boolean; embedding: Record<string, unknown> };
    retrieval_evaluation?: { metrics?: Record<string, number> };
  };
}

export interface TraceSummary {
  trace_id: string;
  services: string[];
  span_count: number;
  duration_ms: number;
  spans: Array<{ span_id: string; name: string; service: string; duration_ms: number; depth: number; status: string }>;
}

export interface BrowserSettings {
  profile: string;
  homepage: string;
  search_engine: string;
  default_zoom: number;
  adblock_enabled: boolean;
  adblock_allowlist: string[];
  downloads_enabled: boolean;
  gpu_mode: 'default' | 'disabled' | 'low_power';
  clear_on_exit: boolean;
  send_do_not_track: boolean;
  save_passwords: boolean;
}

export interface HistoryEntry {
  id: number;
  url: string;
  title: string;
  profile: string;
  session_id?: string;
  tab_id?: string;
  visited_at: string;
  deduped?: boolean;
}

export interface VaultEntry {
  id: number;
  origin: string;
  username: string;
  protector?: string;
  password_set: boolean;
  created_at?: string;
  updated_at?: string;
}

export interface VaultFillTicket {
  ticket: string;
  origin: string;
  username: string;
  expires_in: number;
  single_use: boolean;
}

export interface VaultCredentials {
  origin: string;
  username: string;
  password: string;
}

export interface BrowserActionRecord {
  id: string;
  session_id: string;
  tab_id: string;
  page_url: string;
  action: 'navigate' | 'click' | 'type' | 'scroll' | 'click_at' | 'key' | 'open_tab' | 'switch_tab';
  arguments: Record<string, unknown>;
  status: 'pending' | 'completed' | 'failed';
  approval_digest?: string;
  requested_by?: string;
  observation?: Record<string, unknown> | null;
  error?: string;
}

export const browserApi = {
  capabilities: () => request<{ contract: string; coordination: Record<string, unknown> }>('/browser/capabilities'),
  createSession: (profile = 'default') =>
    request<BrowserSession>('/browser/sessions', { method: 'POST', body: JSON.stringify({ profile }) }),
  session: (sessionId: string) => request<BrowserSession>(`/browser/sessions/${sessionId}`),
  createTab: (sessionId: string, url?: string, title?: string) =>
    request<BrowserTab>(`/browser/sessions/${sessionId}/tabs`, {
      method: 'POST',
      body: JSON.stringify({ url: url || null, title: title || null }),
    }),
  activateTab: (sessionId: string, tabId: string) =>
    request<BrowserTab>(`/browser/sessions/${sessionId}/tabs/${tabId}/activate`, { method: 'POST' }),
  closeTab: (sessionId: string, tabId: string) =>
    request<{ closed_tab_id: string; active_tab_id: string; successor: BrowserTab }>(
      `/browser/sessions/${sessionId}/tabs/${tabId}`,
      { method: 'DELETE' },
    ),
  updateTab: (
    sessionId: string,
    tabId: string,
    body: { state?: string; url?: string; title?: string; error?: string; event?: string },
  ) =>
    request<BrowserTab>(`/browser/sessions/${sessionId}/tabs/${tabId}/state`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  recordEvent: (sessionId: string, event: string, data: Record<string, unknown>) =>
    request<unknown>(`/browser/sessions/${sessionId}/events`, {
      method: 'POST',
      body: JSON.stringify({ event, data }),
    }),
  inspect: (payload: {
    session_id: string;
    tab_id: string;
    request_id: string;
    url: string;
    title: string;
    ready_state: string;
    selected_text: string;
    main_text: string;
    links: Array<{ href: string; text: string }>;
    metadata: Record<string, string>;
    interactive?: Array<{ tag: string; role?: string; type?: string; text: string; selector: string; href?: string }>;
    flash?: Array<{ url: string; kind: string; title?: string }>;
    screenshot_path?: string;
    scroll_x?: number;
    scroll_y?: number;
  }) =>
    request<InspectionRecord>('/browser/inspect', { method: 'POST', body: JSON.stringify(payload) }),
  researchPage: (sessionId: string, tabId: string, objective = '') =>
    request<{ research_id: string; status: string; trace_id?: string | null }>('/browser/research', {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId, tab_id: tabId, objective, wait: false }),
    }),
  research: (researchId: string) => request<ResearchSummary['result']>(`/internet/research/${researchId}`),
  memoryProposal: (sessionId: string, tabId: string, quote: string, note = '') =>
    request<MemoryProposal>('/browser/memory-proposal', {
      method: 'POST',
      body: JSON.stringify({ session_id: sessionId, tab_id: tabId, quote, note }),
    }),
  admitMemory: (proposal: MemoryProposal) =>
    request<{ memory: { memory_id: string; version: number; memory_type: string }; classification: string }>(
      '/browser/memory-proposal/admit',
      { method: 'POST', body: JSON.stringify({ proposal, reviewed: true }) },
    ),
  memoryRecord: (memoryId: string) =>
    request<{ memory_id: string; version: number; predicate: string; subject: { name: string }; object: Record<string, unknown>; evidence: Array<{ quote: string; source_id: string }>; provenance: Record<string, unknown> }>(
      `/memory/records/${memoryId}`,
    ),
  trace: (traceId: string) => request<TraceSummary>(`/telemetry/traces/${traceId}`),
  internetCapabilities: () =>
    request<{ cloud: { available: boolean; reason: string }; semantic_index: { available: boolean; model_id?: string } }>(
      '/internet/capabilities',
    ),
  settings: () => request<{ contract: string; settings: BrowserSettings }>('/browser/settings'),
  updateSettings: (patch: Partial<BrowserSettings>) =>
    request<{ contract: string; settings: BrowserSettings }>('/browser/settings', {
      method: 'PUT', body: JSON.stringify(patch),
    }),
  recordHistory: (body: { url: string; title?: string; profile?: string; session_id?: string; tab_id?: string }) =>
    request<{ entry: HistoryEntry }>('/browser/history', { method: 'POST', body: JSON.stringify(body) }),
  history: (q = '', limit = 100, profile?: string) => {
    const params = new URLSearchParams({ q, limit: String(limit) });
    if (profile) params.set('profile', profile);
    return request<{ entries: HistoryEntry[]; count: number }>(`/browser/history?${params.toString()}`);
  },
  deleteHistory: (id: number) =>
    request<{ deleted: number }>(`/browser/history/${id}`, { method: 'DELETE' }),
  clearHistory: (sessionId = '', profile = '') => {
    const params = new URLSearchParams();
    if (sessionId) params.set('session_id', sessionId);
    if (profile) params.set('profile', profile);
    const qs = params.toString();
    return request<{ removed: number }>(`/browser/history${qs ? `?${qs}` : ''}`, { method: 'DELETE' });
  },
  vaultList: () =>
    request<{ entries: VaultEntry[]; count: number; protector: string; note: string }>('/browser/vault'),
  vaultSave: (body: { site_url: string; username: string; password: string }) =>
    request<{ entry: VaultEntry; note: string }>('/browser/vault', { method: 'POST', body: JSON.stringify(body) }),
  vaultDelete: (id: number) =>
    request<{ deleted: number }>(`/browser/vault/${id}`, { method: 'DELETE' }),
  vaultFillTicket: (id: number, siteUrl: string) =>
    request<VaultFillTicket>(`/browser/vault/${id}/fill-ticket`, {
      method: 'POST', body: JSON.stringify({ site_url: siteUrl }),
    }),
  vaultConsume: (ticket: string) =>
    request<VaultCredentials>('/browser/vault/fill/consume', {
      method: 'POST', body: JSON.stringify({ ticket }),
    }),
  pendingActions: (sessionId: string) =>
    request<{ actions: BrowserActionRecord[]; count: number }>(
      `/browser/actions?session_id=${encodeURIComponent(sessionId)}&status=pending`,
    ),
  reportActionResult: (actionId: string, body: { observation: Record<string, unknown>; error?: string; status: 'completed' | 'failed' }) =>
    request<{ action: BrowserActionRecord }>(`/browser/actions/${encodeURIComponent(actionId)}/result`, {
      method: 'POST', body: JSON.stringify(body),
    }),
  /** Replay an approved browser tool call through Core's one governed command path. */
  executeApprovedTool: (command: string, args: Record<string, unknown>, approvalId: string) =>
    request<{ status: string; result?: unknown; error?: string | null }>('/api/commands/execute', {
      method: 'POST',
      body: JSON.stringify({ command, arguments: { ...args, approval_id: approvalId }, workspace_id: 'browser' }),
    }),
  agentToolApprovals: () =>
    request<{ items: Array<Record<string, unknown>>; count: number }>('/control/approvals/agent-tools'),
  agentToolDecision: (approvalId: string, approve: boolean, actionDigest: string) =>
    request<Record<string, unknown>>(`/control/approvals/agent-tools/${encodeURIComponent(approvalId)}/decision`, {
      method: 'POST', body: JSON.stringify({ approve, action_digest: actionDigest }),
    }),
};
