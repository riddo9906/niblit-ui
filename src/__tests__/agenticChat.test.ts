import { afterEach, describe, expect, it, vi } from 'vitest';
import { retryExternalApproval, sendAgenticChat } from '../services/agenticChatApi';

afterEach(() => vi.unstubAllGlobals());

describe('governed agent chat transport', () => {
  it('routes local GGUF conversations through Core with tools enabled and streaming disabled', async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        request_id: 'agent-request-1',
        text: 'I inspected the workspace.',
        tool_trace: [{
          tool_call_id: 'call-1',
          tool: 'workspace_list',
          arguments: { path: '' },
          status: 'success',
          duration_ms: 12.4,
        }],
        niblit_model: { executed_model: 'qwen2.5-coder-3b', fallback: false },
      }),
    });
    vi.stubGlobal('fetch', fetcher);
    const result = await sendAgenticChat(
      [{ role: 'user', content: 'Inspect the workspace.' }],
      'qwen2.5-coder-3b',
      undefined,
      'agent-request-1',
    );
    const request = JSON.parse(fetcher.mock.calls[0][1].body);
    expect(fetcher.mock.calls[0][0]).toContain('/v1/inference/chat');
    expect(request).toMatchObject({
      request_id: 'agent-request-1',
      model: 'qwen2.5-coder-3b',
      enable_tools: true,
      stream: false,
    });
    expect(result.text).toBe('I inspected the workspace.');
    expect(result.tool_trace[0].tool).toBe('workspace_list');
  });

  it('surfaces governed Core errors without converting them into assistant text', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 403,
      json: async () => ({ error: { code: 'tools_not_enabled', message: 'Tools are not available.' } }),
    }));
    await expect(sendAgenticChat([], 'qwen2.5-coder-3b')).rejects.toThrow('Tools are not available.');
  });

  it('rejects malformed successful responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ tool_trace: [] }),
    }));
    await expect(sendAgenticChat([], 'qwen2.5-coder-3b')).rejects.toThrow('text is missing');
  });

  it('runs automatic Retry Codex through the operator retry route', async () => {
    const fetcher = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        approval_id: 'niblit-apr-test',
        decision: 'approve_once',
        approval_status: 'approved',
        text: 'The approved edit applied.',
        source: 'codex_cli',
        retry: {
          approval_id: 'niblit-apr-test',
          tool: 'niblit_shared_edit',
          decision: 'approve_once',
          automatic: true,
        },
        tool_trace: [{
          tool_call_id: 'retry-call-1',
          tool: 'niblit_shared_edit',
          status: 'success',
          arguments: { path: 'ROADMAP.md', approval_id: 'niblit-apr-test' },
        }],
      }),
    });
    vi.stubGlobal('fetch', fetcher);
    const result = await retryExternalApproval('niblit-apr-test');
    expect(fetcher.mock.calls[0][0]).toContain('/api/operator/approvals/niblit-apr-test/retry');
    expect(fetcher.mock.calls[0][1]).toMatchObject({ method: 'POST' });
    expect(result.text).toBe('The approved edit applied.');
    expect(result.retry?.automatic).toBe(true);
    expect(result.tool_trace[0].status).toBe('success');
  });

  it('surfaces automatic Retry Codex refusals', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: false,
      status: 409,
      json: async () => ({ detail: 'approval_not_decided: approve or deny the external approval first' }),
    }));
    await expect(retryExternalApproval('niblit-apr-test')).rejects.toThrow('approval_not_decided');
  });
});
