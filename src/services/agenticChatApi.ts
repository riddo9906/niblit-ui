import { apiUrl } from '../config/api';
import { readPreferences } from '../lib/preferences';
import type { CloudChatMessage } from './niblitApi';

export interface AgentToolTrace {
  tool_call_id: string;
  tool: string;
  arguments?: Record<string, unknown>;
  status: string;
  duration_ms?: number;
  error?: string;
  note?: string;
  approval_id?: string;
  approval_display?: {
    command_id?: string;
    command?: string;
    cwd?: string;
    timeout_seconds?: number;
  };
  result?: unknown;
}

export interface AgenticChatResponse {
  request_id?: string;
  text: string;
  tool_trace: AgentToolTrace[];
  niblit_model?: {
    requested_model?: string | null;
    resolved_model?: string | null;
    executed_model?: string | null;
    fallback?: boolean;
    fallback_reason?: string | null;
  };
  memory_retrieval?: {
    enabled?: boolean;
    citations?: string[];
    issues?: string[];
  };
  saved_memory?: { record_id?: string; kind?: string; label?: string; delete_hint?: string };
  memory_record_id?: string;
  stopped?: string;
}

/**
 * Run a local model through Core's governed agent loop.
 *
 * The model proposes tool calls; Core validates the registered schema,
 * enforces permission metadata, executes the capability and returns the
 * observation to the same model conversation. The model never executes tools.
 */
export async function sendAgenticChat(
  messages: CloudChatMessage[],
  model: string,
  signal?: AbortSignal,
  requestId: string = crypto.randomUUID(),
  workspaceId: string = 'chat',
): Promise<AgenticChatResponse> {
  const preferences = readPreferences();
  const response = await fetch(apiUrl('/v1/inference/chat'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      request_id: requestId,
      model,
      messages,
      workspace_id: workspaceId,
      stream: false,
      temperature: preferences.temperature,
      max_tokens: preferences.maxTokens,
      enable_tools: true,
    }),
    signal,
  });

  const payload = await response.json() as AgenticChatResponse & {
    error?: { code?: string; message?: string } | string;
  };
  if (!response.ok) {
    const detail = typeof payload.error === 'string'
      ? payload.error
      : payload.error?.message || payload.error?.code;
    throw new Error(detail || `Governed agent request failed (HTTP ${response.status})`);
  }
  if (typeof payload.text !== 'string') {
    throw new Error('Core returned an invalid agent response: text is missing.');
  }
  return {
    ...payload,
    text: payload.text,
    tool_trace: Array.isArray(payload.tool_trace) ? payload.tool_trace : [],
  };
}

export interface AgentToolApprovalResult {
  status: string;
  tool: string;
  result?: unknown;
  error?: string;
  request_id?: string;
  approval_scope?: string;
  persistent_permission_changed?: boolean;
}

export async function approveAgentTool(
  approvalId: string,
  decision: 'approve_once' | 'deny' = 'approve_once',
): Promise<AgentToolApprovalResult> {
  const response = await fetch(apiUrl('/api/agent/tools/approve-once'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ approval_id: approvalId, decision }),
  });
  const payload = await response.json() as AgentToolApprovalResult & {
    detail?: string;
    error?: string | { message?: string };
  };
  if (!response.ok) {
    const detail = payload.error || payload.detail;
    throw new Error(detail || 'The one-time tool approval could not be completed.');
  }
  return payload;
}

export interface AgentToolCatalogItem {
  name: string;
  description: string;
  category: string;
  risk_class: string;
  side_effect_level: string;
  requires_authorization: boolean;
  available: boolean;
}

export interface AgentToolCatalog {
  core_bound: boolean;
  registry_ready: boolean;
  tool_count: number;
  tools: AgentToolCatalogItem[];
  mcp: {
    available: boolean;
    servers: Record<string, { available: boolean; [key: string]: unknown }>;
  };
  skills: {
    count: number;
    skills: Array<{ name: string; description: string; source: string }>;
  };
}

export async function fetchAgentToolCatalog(signal?: AbortSignal): Promise<AgentToolCatalog> {
  const response = await fetch(apiUrl('/api/agent/tools'), { signal });
  if (!response.ok) {
    throw new Error(`Agent capability catalogue unavailable (HTTP ${response.status})`);
  }
  const payload = await response.json() as AgentToolCatalog;
  if (!Array.isArray(payload.tools) || !Number.isInteger(payload.tool_count)) {
    throw new Error('Core returned an invalid agent capability catalogue.');
  }
  return payload;
}
