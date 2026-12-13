import { apiUrl } from '../config/api';

export interface NativeModelProfile {
  profile_id: string;
  version: number;
  ctx_size: number;
  n_gpu_layers: number;
  kv_cache_k: string;
  kv_cache_v: string;
  validated: boolean;
}

export interface NativeModelRecord {
  model_id: string;
  name: string;
  architecture: string;
  quantization: string;
  context_window: number;
  file_size: number;
  sha256: string;
  capabilities: string[];
  validation_status: string;
  active: boolean;
  active_profile_id: string;
  previous_profile_id: string;
  profiles?: NativeModelProfile[];
}

export interface NativeResourceSnapshot {
  cpu_count: number;
  system_ram_total_mb: number;
  system_ram_available_mb: number;
  vulkan_available: boolean;
  primary_gpu?: { device_id: string; name: string; total_vram_mb: number; free_vram_mb: number } | null;
  active_loaded_models: string[];
}

export interface NativeMemoryHealth {
  healthy: boolean;
  qdrant_url: string;
  collections_status?: number;
  collections?: string[];
  active_embedding_profile?: { profile_id: string; model_id: string; dimensions: number };
}

export interface NativeInferenceBinding {
  model_id: string;
  profile_id: string;
  model_path: string;
  ctx_size: number;
  runtime_version: string;
}

export interface NativeInferenceHealth {
  contract: string;
  ready: boolean;
  endpoint?: string;
  binding?: NativeInferenceBinding | null;
  binding_error?: { code: string; message: string } | null;
  runtime?: { ready: boolean; status: string; http_status?: number };
  runtime_version?: string;
  model_match?: boolean | null;
  embeddings?: {
    active_provider?: string;
    local?: { available: boolean; code?: string; model_id?: string };
    remote?: { enabled: boolean };
  };
  rerank?: { available: boolean; registered?: unknown[]; remote_fallback?: boolean };
  checks?: { check: string; ok: boolean }[];
}

export interface NativeChatResult {
  contract: string;
  correlation_id: string;
  model_id: string;
  profile_id: string;
  provider: string;
  runtime_version?: string;
  text: string;
  duration_ms?: number;
}

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(apiUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Core answers a refusal as {detail: {code, message, detail}}. Read the
    // message; a nested object used to be stringified into "[object Object]".
    const detail = data?.detail;
    const message =
      (detail && typeof detail === 'object' && typeof detail.message === 'string' && detail.message) ||
      (detail && typeof detail === 'object' && typeof detail.detail === 'string' && detail.detail) ||
      (typeof detail === 'string' && detail) ||
      `HTTP ${res.status}`;
    throw new Error(message);
  }
  return data as T;
}

export const nativeLlmApi = {
  listModels: () => req<{ models: NativeModelRecord[] }>('/api/v1/models'),
  discover: (validate = false) => req<{ discovered: number; models: NativeModelRecord[] }>(`/api/v1/models/discover?validate=${validate}`, { method: 'POST' }),
  validate: (id: string) => req(`/api/v1/models/${encodeURIComponent(id)}/validate`, { method: 'POST', body: JSON.stringify({ compute_hash: true }) }),
  activate: (id: string) => req(`/api/v1/models/${encodeURIComponent(id)}/activate`, { method: 'POST', body: JSON.stringify({ sync_cloud: true }) }),
  deactivate: (id: string) => req(`/api/v1/models/${encodeURIComponent(id)}/deactivate`, { method: 'POST' }),
  rollback: (id: string) => req(`/api/v1/models/${encodeURIComponent(id)}/rollback`, { method: 'POST' }),
  resources: () => req<NativeResourceSnapshot>('/api/v1/inference/resources'),
  memoryHealth: () => req<NativeMemoryHealth>('/api/v1/memory/health'),
  inferenceHealth: () => req<NativeInferenceHealth>('/api/v1/inference/health'),
  chat: (messages: { role: string; content: string }[], maxTokens = 64) =>
    req<NativeChatResult>('/api/v1/inference/chat', {
      method: 'POST',
      body: JSON.stringify({ messages, max_tokens: maxTokens, stream: false }),
    }),
};
