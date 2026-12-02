import { apiUrl } from '../config/api';

/**
 * Typed client for Core's capability registry (MCP servers, tools, skills).
 *
 * Every value comes from the persistent registry Core enforces at execution
 * time — this client never invents capability state. Mutations return the
 * backend's own receipt, including refusals.
 */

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
    const detail = record.detail ?? record.error ?? `HTTP ${response.status}`;
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
  }
  return payload as T;
}

export interface McpToolRecord {
  remote_name: string;
  public_name: string;
  risk_class: string | null;
  requires_authorization: boolean;
}

export interface McpServerRecord {
  server_id: string;
  display_name: string;
  transport: string;
  protocol_version: string | null;
  trust_level: string | null;
  execution_profile: string | null;
  enabled: boolean;
  health: string;
  last_error: string | null;
  last_checked: string | null;
  connected_at: string | null;
  manifest_hash: string | null;
  version: string | null;
  tools: McpToolRecord[];
}

export interface ToolRegistryRecord {
  tool_id: string;
  provider: string;
  provider_type: string | null;
  version: string | null;
  risk_class: string | null;
  side_effect_level: string | null;
  requires_authorization: boolean;
  permissions: string[];
  allowed_workspaces: string[];
  schema_hash: string | null;
}

export interface SkillRecord {
  skill_id: string;
  name: string;
  version: string;
  description: string;
  trust_state: string;
  enabled: boolean;
  required_capabilities: string[];
  allowed_workspaces: string[];
  constraints: string[];
  success_criteria: string[];
  path: string;
  instructions?: string | null;
}

export interface ExecutionRecord {
  id: number;
  tool_id: string | null;
  status: string;
  duration_ms: number | null;
  error: string | null;
  trace_id: string | null;
  recorded_at: string | null;
}

export interface AuditEvent {
  event: string;
  subject: string | null;
  outcome: string | null;
  detail: string | null;
  recorded_at: string | null;
}

export interface CapabilitySnapshot {
  contract: string;
  schema_version: number;
  generated_at: string;
  registry_path: string;
  servers: McpServerRecord[];
  tools: ToolRegistryRecord[];
  skills: SkillRecord[];
  activity: ExecutionRecord[];
  audit: AuditEvent[];
  counts: {
    mcp_servers: number;
    mcp_servers_healthy: number;
    tools: number;
    mcp_tools: number;
    native_tools: number;
    skills: number;
    approval_gated_tools: number;
  };
}

export interface CapabilityResolution {
  workspace_id: string;
  actor_id: string;
  approved: ToolRegistryRecord[];
  denied: Array<ToolRegistryRecord & { reason: string }>;
  approved_count: number;
  denied_count: number;
}

export interface SyncReceipt {
  published: string[];
  tools: number;
  skills: number;
  snapshot: CapabilitySnapshot;
}

export const capabilitiesApi = {
  registry: () => request<CapabilitySnapshot>('/api/capabilities/registry'),
  sync: () => request<SyncReceipt>('/api/capabilities/sync', { method: 'POST' }),
  resolve: (workspaceId: string) =>
    request<CapabilityResolution>(`/api/capabilities/resolve?workspace_id=${encodeURIComponent(workspaceId)}`),
  setServerEnabled: (serverId: string, enabled: boolean) =>
    request<{ server_id: string; enabled: boolean; removed_tools: string[] }>(
      `/api/capabilities/mcp-servers/${encodeURIComponent(serverId)}/enabled`,
      { method: 'POST', body: JSON.stringify({ enabled }) },
    ),
  reconnectServer: (serverId: string) =>
    request<Record<string, unknown>>(
      `/api/capabilities/mcp-servers/${encodeURIComponent(serverId)}/reconnect`,
      { method: 'POST' },
    ),
  skill: (skillId: string) => request<SkillRecord>(`/api/capabilities/skills/${encodeURIComponent(skillId)}`),
};
