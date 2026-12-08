import { describe, it, expect } from 'vitest';
import { summarizeDurableTaskStates } from '../pages/ControlPlanePage';
import { filterMcpAuditEvents } from '../components/McpControlPanel';
import type { AgentTaskRecord } from '../services/controlPlaneApi';
import type { McpAuditEvent } from '../services/mcpControlApi';

function taskRecord(id: string, state: string): AgentTaskRecord {
  return {
    id,
    intent: `Intent ${id}`,
    objective: `Objective ${id}`,
    state,
    steps: [],
  };
}

function auditEvent(requestId: string, authorizationOutcome: string, executionOutcome = 'success'): McpAuditEvent {
  return {
    at: 1733200000,
    request_id: requestId,
    trace_id: `trace-${requestId}`,
    principal_id: 'gemini.collaborator',
    client_id: 'gemini',
    role: 'niblit.engineering_operator',
    workspace_id: 'code',
    capability_id: 'niblit.repository.inspect',
    tool_name: 'niblit_inspect_repository',
    authorization_outcome: authorizationOutcome,
    execution_outcome: executionOutcome,
    reason_code: authorizationOutcome === 'denied' ? 'scope_denied' : null,
    duration_ms: 42,
  };
}

describe('ControlPlanePage durable task state counts', () => {
  it('aggregates task counts per state and returns an empty map for no tasks', () => {
    expect(summarizeDurableTaskStates([])).toEqual({});
    const counts = summarizeDurableTaskStates([
      taskRecord('t-1', 'COMPLETED'),
      taskRecord('t-2', 'COMPLETED'),
      taskRecord('t-3', 'WAITING_FOR_APPROVAL'),
      taskRecord('t-4', 'CANCELLED'),
    ]);
    expect(counts).toEqual({
      COMPLETED: 2,
      WAITING_FOR_APPROVAL: 1,
      CANCELLED: 1,
    });
  });
});

describe('McpControlPanel audit filter', () => {
  const events: McpAuditEvent[] = [
    auditEvent('req-1', 'allowed', 'success'),
    auditEvent('req-2', 'authorized', 'success'),
    auditEvent('req-3', 'denied', 'denied'),
  ];

  it('returns all events when filter is all', () => {
    expect(filterMcpAuditEvents(events, 'all')).toHaveLength(3);
  });

  it('filters to allowed and authorized events', () => {
    const allowed = filterMcpAuditEvents(events, 'allowed');
    expect(allowed.map((e) => e.request_id)).toEqual(['req-1', 'req-2']);
  });

  it('filters to denied and non-permitted events', () => {
    const denied = filterMcpAuditEvents(events, 'denied');
    expect(denied.map((e) => e.request_id)).toEqual(['req-3']);
  });
});
