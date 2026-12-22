import { apiUrl } from '../config/api';

export type JsonRecord = Record<string, any>;

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = text; }
  }
  if (!response.ok) {
    const record = payload && typeof payload === 'object' ? payload as JsonRecord : { detail: payload };
    const detail = record.detail;
    let message = `HTTP ${response.status}`;
    if (typeof detail === 'string') message = detail;
    else if (detail && typeof detail === 'object') {
      const d = detail as JsonRecord;
      message = [d.code, d.detail].filter(Boolean).join(': ') || JSON.stringify(detail);
    } else if (detail) message = JSON.stringify(detail);
    throw new Error(message);
  }
  return payload as T;
}

const post = <T>(path: string, body: JsonRecord) => request<T>(path, { method: 'POST', body: JSON.stringify(body) });

export const accessApprovalsApi = {
  overview: () => request<JsonRecord>('/control/approvals/overview'),
  shopifyStatus: () => request<JsonRecord>('/control/approvals/shopify/status'),
  shopifyRecheck: () => post<JsonRecord>('/control/approvals/shopify/recheck', {}),
  shopifyDecision: (draftId: string, approve: boolean, payloadHash: string, note = '') =>
    post<JsonRecord>(`/control/approvals/shopify/drafts/${encodeURIComponent(draftId)}/decision`,
      { approve, payload_hash: payloadHash, note }),
  mcpList: () => request<JsonRecord>('/control/approvals/mcp'),
  mcpDecision: (gateway: string, requestId: string, approve: boolean, expectedClientId: string, scopes: string[]) =>
    post<JsonRecord>(`/control/approvals/mcp/${encodeURIComponent(gateway)}/requests/${encodeURIComponent(requestId)}/decision`,
      { approve, expected_client_id: expectedClientId, scopes }),
  mcpApproveAll: () => post<JsonRecord>('/control/approvals/mcp/approve-all', { approve: true }),
  mcpAfk: (enabled: boolean, hours = 8) => post<JsonRecord>('/control/approvals/mcp/afk', { approve: enabled, enabled, hours }),
  training: () => request<JsonRecord>('/control/approvals/training'),
  trainingIssue: () => post<JsonRecord>('/control/approvals/training/issue', { approve: true }),
  trainingDecision: (approvalId: string, approve: boolean, actionDigest: string, note = '') =>
    post<JsonRecord>(`/control/approvals/training/${encodeURIComponent(approvalId)}/decision`,
      { approve, action_digest: actionDigest, note }),
  liveStatus: () => request<JsonRecord>('/control/approvals/live/status'),
  liveSwitch: (enabled: boolean) => post<JsonRecord>('/api/trading/trade/live/switch',
    { enabled, confirm: enabled ? 'ENABLE_LIVE_ORDERS' : '' }),
  livePreview: (body: JsonRecord) => post<JsonRecord>('/control/approvals/live/preview', body),
  liveConfirm: (approvalId: string, ticketId: string, actionDigest: string) =>
    post<JsonRecord>('/control/approvals/live/confirm',
      { approve: true, approval_id: approvalId, ticket_id: ticketId, action_digest: actionDigest }),
  liveDeny: (approvalId: string, ticketId: string, actionDigest: string) =>
    post<JsonRecord>('/control/approvals/live/deny',
      { approve: true, approval_id: approvalId, ticket_id: ticketId, action_digest: actionDigest }),
  agentToolApprovals: () => request<JsonRecord>('/control/approvals/agent-tools'),
  agentToolDecision: (approvalId: string, approve: boolean, actionDigest: string) =>
    post<JsonRecord>(`/control/approvals/agent-tools/${encodeURIComponent(approvalId)}/decision`,
      { approve, action_digest: actionDigest }),
};
