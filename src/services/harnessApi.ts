import { apiUrl } from '../config/api';

export type JsonRecord = Record<string, any>;

export class HarnessApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'HarnessApiError';
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(45000),
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = text; }
  }
  if (!response.ok) {
    const record = payload && typeof payload === 'object' ? payload as JsonRecord : {};
    const detail = record.detail ?? record.error;
    let message = `HTTP ${response.status}`;
    if (typeof detail === 'string') message = detail;
    else if (detail && typeof detail === 'object') {
      const d = detail as JsonRecord;
      message = [d.code, d.message ?? d.detail].filter(Boolean).join(': ') || JSON.stringify(detail);
    } else if (detail) message = JSON.stringify(detail);
    throw new HarnessApiError(message, response.status);
  }
  return payload as T;
}

export const harnessApi = {
  list: (probe = true) => request<JsonRecord>(`/api/harnesses?probe=${probe ? 1 : 0}`),
  selection: () => request<JsonRecord>('/api/harnesses/selection'),
  select: (harness: string, model?: string) => request<JsonRecord>('/api/harnesses/select', {
    method: 'POST',
    body: JSON.stringify(model ? { harness, model } : { harness }),
  }),
};
