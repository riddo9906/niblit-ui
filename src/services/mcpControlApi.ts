import { apiUrl } from '../config/api';

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(10000),
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = text; }
  }
  if (!response.ok) {
    const record = payload && typeof payload === 'object'
      ? payload as Record<string, unknown> : { detail: payload };
    throw new Error(typeof record.detail === 'string'
      ? record.detail : record.detail ? JSON.stringify(record.detail) : `HTTP ${response.status}`);
  }
  return payload as T;
}

export interface McpClientProfile {
  profile_id: string;
  enabled: boolean;
  display_name: string;
  client_family: string;
  expected_principal_ids: string[];
  default_workspace: string;
  allowed_root_ids: string[];
  transports: string[];
  include_desktop_tools: boolean;
  expected_tool_count: number;
  notes: string;
}

export interface WorkspaceSelectionSettings {
  contract: string;
  version: number;
  default_workspace: string;
  active_root_id: string;
  pinned_root_ids: string[];
  allowed_root_ids: string[];
  selection_precedence: string[];
  workspace_roots: Record<string, string>;
  limits: Record<string, number>;
  allowed_command_profiles_by_workspace: Record<string, string[]>;
  allowed_command_profiles_by_role: Record<string, string[]>;
  dirty_tree_policy: Record<string, boolean>;
  approval_binding: Record<string, string | boolean>;
}

export interface McpGatewayStatus {
  gateway_url: string;
  healthz_http_status: number | null;
  gateway_status_http_status?: number | null;
  configured_resources?: string[];
  configured_prompts?: string[];
  live_health: {
    status?: string;
    contract?: string;
    server_id?: string;
    version?: string;
    identity_configured?: boolean;
    core?: { reachable?: boolean; detail?: string };
    oauth_enabled?: boolean | null;
  } | null;
  gateway_state: 'healthy' | 'degraded' | 'offline';
  configured_process_profile: string | null;
  configured_tool_count: number | null;
  live_tool_count: number | null;
  live_tool_count_state: string;
  connected_sessions: { state: string; detail: string };
  desktop_approval_binding: {
    authority: string;
    tool_binding: boolean;
    principal_binding: boolean;
    ttl_binding: boolean;
    single_use: boolean;
    canonical_workspace_root_binding: boolean;
    target_path_binding: boolean;
    content_digest_binding: boolean;
    argv_digest_binding: boolean;
    queue_enumeration: boolean;
    queue_endpoint: string;
    approval_ids_exposed_in_queue: boolean;
    status: string;
  };
}

export interface McpPrincipal {
  principal_id: string;
  role: string;
  client_id: string;
  enabled: boolean;
  scopes: string[];
  workspaces: string[];
}

export interface McpAuditEvent {
  at: number;
  request_id: string;
  trace_id: string;
  principal_id: string;
  client_id: string;
  role: string;
  workspace_id: string;
  capability_id: string;
  tool_name: string;
  authorization_outcome: string;
  execution_outcome: string;
  reason_code: string | null;
  duration_ms: number | null;
}

export interface McpTaskApproval {
  task_id: string;
  task_state: string;
  step_index: number;
  capability: string;
  step_status: string;
  approval_id: string | null;
  approval_binding: string;
}

export interface McpAgentTask {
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

export interface McpDesktopApproval {
  principal_id: string;
  tool_name: string;
  workspace_root: string;
  action_digest: string;
  created_at: number;
  expires_at: number;
  status: string;
}

export const mcpControlApi = {
  profiles: () => request<{ profiles: McpClientProfile[]; catalogue: { state: string; resources: string[]; prompts: string[] } }>('/control/mcp/profiles'),
  status: () => request<McpGatewayStatus>('/control/mcp/status'),
  principals: () => request<{ principals: McpPrincipal[] }>('/control/mcp/principals'),
  taskApprovals: () => request<{ items: McpTaskApproval[]; count: number; desktop_approval_queue: { available: boolean; endpoint?: string; approval_ids_exposed?: boolean; reason?: string } }>('/control/mcp/task-approvals'),
  desktopApprovals: () => request<{ items: McpDesktopApproval[]; count: number; approval_ids_exposed: boolean }>('/control/mcp/desktop-approvals'),
  auditEvents: () => request<{ items: McpAuditEvent[] }>('/control/mcp/audit?limit=100'),
  workspaceSelection: () => request<{ settings: WorkspaceSelectionSettings; sha256: string }>('/control/workspace-selection'),
  tasks: () => request<{ contract: string; tasks: McpAgentTask[] }>('/api/tasks?limit=25'),
  saveWorkspaceSelection: (settings: WorkspaceSelectionSettings, expectedSha256: string) =>
    request<{ settings: WorkspaceSelectionSettings; sha256: string; audit_recorded: boolean }>('/control/workspace-selection', {
      method: 'PUT',
      body: JSON.stringify({ settings, expected_sha256: expectedSha256, confirm: true }),
    }),
  taskControl: (
    taskId: string,
    action: 'authorize' | 'approve' | 'run' | 'resume' | 'pause' | 'cancel' | 'recover',
    step?: number,
    confirmed = false,
  ) => request<Record<string, unknown>>(`/api/tasks/${encodeURIComponent(taskId)}/control`, {
    method: 'POST',
    body: JSON.stringify({ action, confirmed, ...(step === undefined ? {} : { step }) }),
  }),
};
