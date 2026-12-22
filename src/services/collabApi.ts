import { apiUrl } from '../config/api';

export type JsonRecord = Record<string, any>;

export class CollabApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'CollabApiError';
    this.status = status;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(30000),
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) { try { payload = JSON.parse(text); } catch { payload = text; } }
  if (!response.ok) {
    const record = payload && typeof payload === 'object' ? payload as JsonRecord : {};
    const detail = record.detail ?? record.error;
    const message = typeof detail === 'string' ? detail : (detail?.message ?? JSON.stringify(detail ?? `HTTP ${response.status}`));
    throw new CollabApiError(String(message), response.status);
  }
  return payload as T;
}

export const collabApi = {
  room: (roomId = 'agent-collab', after = 0) =>
    request<JsonRecord>(`/api/collab/room?room_id=${encodeURIComponent(roomId)}&after=${after}`),
  post: (body: { message: string; recipient?: string; reply_to?: string; ping_targets?: string[]; room_id?: string }) =>
    request<JsonRecord>('/api/collab/messages', { method: 'POST', body: JSON.stringify(body) }),
  ping: (body: { message_id: string; targets: string[]; room_id?: string }) =>
    request<JsonRecord>('/api/collab/ping', { method: 'POST', body: JSON.stringify(body) }),
};
