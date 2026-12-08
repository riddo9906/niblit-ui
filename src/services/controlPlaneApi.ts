import { apiUrl } from '../config/api';

/**
 * Typed client for the Niblit control plane.
 *
 * Every call surfaces the server's own error text. Mutations never assume
 * success: the caller receives the operation receipt returned by the backend,
 * which reports the observed outcome (including a refusal).
 */

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(20000),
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
    const detail = payload && typeof payload === 'object' ? payload : { detail: payload };
    const record = detail as Record<string, unknown>;
    const message =
      typeof record.detail === 'string'
        ? record.detail
        : record.detail
          ? JSON.stringify(record.detail)
          : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload as T;
}

export interface ModelRecord {
  model_id: string;
  display_name: string;
  path: string;
  size_bytes: number;
  size_human: string;
  sha256: string | null;
  architecture: string | null;
  quantisation: string | null;
  context_length: number | null;
  parameter_count: number | null;
  enabled: boolean;
  loaded: boolean;
  exists: boolean;
  last_error: string | null;
  last_loaded_at: string | null;
  suitability?: Suitability;
}

export interface Suitability {
  model_id: string;
  weights_human: string;
  estimated_runtime_human: string;
  available_memory_human: string;
  context_length: number;
  verdict: string;
  method: string;
}

export interface RoleEntry {
  description: string;
  model_id: string | null;
  model_name: string | null;
  resolved: boolean;
  updated_at: string | null;
}

export interface ModelInventory {
  models: ModelRecord[];
  roles: Record<string, RoleEntry>;
  runtime: { available: boolean; status?: Record<string, unknown>; error?: string };
}

export interface ServiceRecord {
  service_id: string;
  display_name: string;
  kind: string;
  host: string;
  port: number | null;
  health_path: string | null;
  state: string;
  detail: string;
  latency_ms: number | null;
  pid: number | null;
  managed: boolean;
  command: string[];
  probed_at: string;
}

export interface ServiceStatus {
  services: ServiceRecord[];
  healthy: number;
  listening: number;
  offline: number;
}

export interface CapabilityRecord {
  capability_id: string;
  display_name: string;
  category: string;
  contract: string;
  provider: string;
  permissions: string[];
  enabled: boolean;
  available?: boolean;
  health: string;
  detail: string;
  state?: string;
}

export interface CapabilityStatus {
  capabilities: CapabilityRecord[];
  available: number;
  enabled: number;
  unavailable: string[];
}

export interface ProviderRecord {
  provider: string;
  available: boolean;
  reason: string | null;
  model: string | null;
}

export interface ProviderReport {
  contract: string;
  active: string | null;
  providers: ProviderRecord[];
  available: number;
  total: number;
  probed_at: string;
  error?: string;
}

export interface AuditEntry {
  seq: number;
  at: string;
  actor: string;
  action: string;
  target: string;
  outcome: string;
  detail: Record<string, unknown>;
}

export interface ControlOverview {
  models: {
    model_count: number;
    enabled: number;
    loaded: string[];
    total_human: string;
    missing_files: string[];
    roots: string[];
    memory: { total_human: string; available_human: string };
  };
  services: ServiceStatus;
  capabilities: CapabilityStatus;
  audit: AuditEntry[];
}

export interface ArchitectureSummary {
  verified: boolean;
  verified_at?: string;
  counts?: Record<string, number>;
  per_layer?: Record<string, Record<string, number>>;
  nodes?: Array<Record<string, unknown>>;
  detail?: string;
}

export interface ArchitecturePayload {
  layers: Record<string, string>;
  catalogue: Array<Record<string, unknown>>;
  last_verification: ArchitectureSummary;
}

export interface CoreRuntimeStatus {
  runtime?: {
    active_provider?: string;
    runtime_mode?: string;
    local_model_manager?: { active_model?: string | null; active_model_state?: string | null };
    inference_route?: {
      backend_url?: string | null;
      cloud_runtime?: {
        status?: string;
        default_model?: string | null;
        runtime_name?: string;
        reason?: string;
      };
    };
  };
}

export interface AgentTaskRecord {
  id: string;
  intent: string;
  objective: string;
  state: string;
  steps: Array<{
    idx: number;
    capability: string;
    workspace_id: string;
    status: string;
    approved: boolean;
    approval_consumed: boolean;
    governance?: { side_effect_level?: string; tool_name?: string };
  }>;
}

export const controlPlaneApi = {
  architecture: () => request<ArchitecturePayload>('/control/architecture'),
  verifyArchitecture: () => request<{ counts: Record<string, number>; total: number; verified_at: string }>('/control/architecture/verify', { method: 'POST' }),
  overview: () => request<ControlOverview>('/control/overview'),
  models: () => request<ModelInventory>('/control/models'),
  discover: (verifyHashes = false) =>
    request<{ registered: string[]; refreshed: string[]; errors: Array<{ path: string; error: string }> }>('/control/models/discover', {
      method: 'POST',
      body: JSON.stringify({ verify_hashes: verifyHashes }),
    }),
  modelAction: (modelId: string, action: 'enable' | 'disable' | 'load' | 'unload' | 'verify') =>
    request<Record<string, unknown>>(`/control/models/${encodeURIComponent(modelId)}/${action}`, { method: 'POST' }),
  assignRole: (role: string, modelId: string | null) =>
    request<RoleEntry>(`/control/roles/${encodeURIComponent(role)}`, { method: 'PUT', body: JSON.stringify({ model_id: modelId }) }),
  route: (role: string) => request<{ role: string; model_id: string | null; model_name?: string; reason: string }>(`/control/route/${role}`),
  services: () => request<ServiceStatus>('/control/services'),
  coreRuntimeStatus: () => request<CoreRuntimeStatus>('/api/status'),
  tasks: () => request<{ contract: string; tasks: AgentTaskRecord[] }>('/api/tasks?limit=25'),
  serviceAction: (serviceId: string, action: 'start' | 'stop' | 'probe') =>
    request<Record<string, unknown>>(`/control/services/${encodeURIComponent(serviceId)}/${action}`, { method: 'POST' }),
  serviceLogs: (serviceId: string, lines = 200) =>
    request<{ lines: string[]; log_path: string; exists: boolean }>(`/control/services/${encodeURIComponent(serviceId)}/logs?lines=${lines}`),
  capabilities: () => request<CapabilityStatus>('/control/capabilities'),
  toggleCapability: (capabilityId: string, enabled: boolean) =>
    request<CapabilityRecord>(`/control/capabilities/${encodeURIComponent(capabilityId)}/toggle`, {
      method: 'POST',
      body: JSON.stringify({ enabled }),
    }),
  audit: (limit = 100) => request<{ entries: AuditEntry[] }>(`/control/audit?limit=${limit}`),
  listeners: () => request<{ listeners: Array<{ host: string; port: number; pid: number | null }> }>('/control/listeners'),
  providers: () => request<ProviderReport>('/control/providers'),
};
