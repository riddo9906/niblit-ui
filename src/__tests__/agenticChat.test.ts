import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendAgenticChat } from '../services/agenticChatApi';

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
});
