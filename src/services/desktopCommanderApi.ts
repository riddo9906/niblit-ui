import { apiUrl } from '../config/api';

export interface DesktopCommanderTool {
  id: string;
  operation: 'read' | 'write' | 'process';
  risk_class: string;
  side_effect_level: string;
  description: string;
  input_schema: {
    type: string;
    properties: Record<string, { type?: string; description?: string; items?: { type?: string } }>;
    required?: string[];
  };
  requires_authorization: boolean;
  owner: string;
  contract: string;
}

export interface DesktopCommanderStatus {
  contract: string;
  policy_version: string;
  available: boolean;
  workspace: {
    root: string | null;
    configured_by: string;
    error?: { code: string; detail: string } | null;
  };
  tool_count: number;
  tools: Array<{ id: string; operation: string; requires_authorization: boolean }>;
  policy: Record<string, unknown>;
  audit: { path: string; recent: number };
}

export interface ExecutionOutcome {
  status: 'ok' | 'requires_approval' | 'refused' | 'error';
  code?: string;
  detail?: string;
  tool?: string;
  operation?: string;
  risk_class?: string;
  audit_id?: string;
  duration_ms?: number;
  result?: Record<string, unknown>;
}

export interface AuditRecord {
  audit_id: string;
  at: string;
  tool: string;
  actor: string;
  operation?: string;
  decision: string;
  code: string;
  arguments?: Record<string, unknown>;
  target?: string | null;
  detail?: string;
}

export const desktopCommanderApi = {
  status: async (signal?: AbortSignal): Promise<DesktopCommanderStatus> => {
    const response = await fetch(apiUrl('/desktop-commander/status'), { signal });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload?.detail || `Core returned ${response.status}`);
    return payload;
  },
  tools: async (signal?: AbortSignal): Promise<{ tools: DesktopCommanderTool[] }> => {
    const response = await fetch(apiUrl('/desktop-commander/tools'), { signal });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload?.detail || `Core returned ${response.status}`);
    return payload;
  },
  audit: async (limit = 25, signal?: AbortSignal): Promise<{ records: AuditRecord[]; path: string }> => {
    const response = await fetch(apiUrl(`/desktop-commander/audit?limit=${limit}`), { signal });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload?.detail || `Core returned ${response.status}`);
    return payload;
  },
  execute: async (tool: string, args: Record<string, unknown>, approve: boolean): Promise<ExecutionOutcome> => {
    const response = await fetch(apiUrl('/desktop-commander/execute'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool, arguments: args, approve }),
      signal: AbortSignal.timeout(150_000),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      throw new Error(payload?.detail || `Core returned ${response.status}`);
    }
    return payload as ExecutionOutcome;
  },
};
