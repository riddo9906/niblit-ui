import { afterEach, describe, expect, it, vi } from 'vitest';
import { sendChatStream } from '../services/niblitApi';

function sseStream(frames: string[]): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const frame of frames) controller.enqueue(encoder.encode(frame));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
}

const data = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;

afterEach(() => vi.unstubAllGlobals());

describe('sendChatStream', () => {
  it('delivers each upstream delta in order and reports a streaming turn', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) => sseStream([
      data({ type: 'status', phase: 'accepted' }),
      data({ type: 'status', phase: 'streaming', provider: 'ollama_a' }),
      data({ type: 'token', delta: 'Hel', index: 0 }),
      data({ type: 'token', delta: 'lo', index: 1 }),
      data({ type: 'done', streaming: true, frames: 2, model: 'qwen2.5-coder:3b' }),
      'data: [DONE]\n\n',
    ]));
    vi.stubGlobal('fetch', fetchMock);

    const tokens: string[] = [];
    const phases: string[] = [];
    const result = await sendChatStream('hi', { model: 'qwen2.5-coder:3b' }, {
      onStatus: (phase) => phases.push(phase),
      onToken: (delta) => tokens.push(delta),
    });

    expect(tokens).toEqual(['Hel', 'lo']);
    expect(phases).toEqual(['accepted', 'streaming']);
    expect(result.streaming).toBe(true);
    expect(result.frames).toBe(2);
    expect(result.model).toBe('qwen2.5-coder:3b');
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain('/chat/stream');
  });

  it('reports a buffered turn as one final frame, not a fake token stream', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseStream([
      data({ type: 'status', phase: 'governed', streaming: false, reason: 'governed_pipeline_does_not_stream' }),
      data({ type: 'token', delta: 'One answer', final: true, index: 0 }),
      data({ type: 'done', streaming: false, frames: 1, model: 'niblit' }),
      'data: [DONE]\n\n',
    ])));

    const seen: Array<{ delta: string; final: boolean }> = [];
    const result = await sendChatStream('hi', { model: 'niblit' }, {
      onToken: (delta, final) => seen.push({ delta, final }),
    });

    expect(seen).toEqual([{ delta: 'One answer', final: true }]);
    expect(result.streaming).toBe(false);
  });

  it('passes the governed tool trace and work cycle from the done frame', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseStream([
      data({ type: 'status', phase: 'governed', streaming: false }),
      data({ type: 'token', delta: 'System is ready.', final: true, index: 0 }),
      data({
        type: 'done', streaming: false, frames: 1, model: 'niblit',
        tool_trace: [{ tool_call_id: 'chat_tool_1', tool: 'runtime_status', status: 'success', duration_ms: 4.2 }],
        work_cycle: { cycle_id: 'task-1', task_id: 'task-1', cycles_run: 1, status: 'completed', stop_reason: 'evidence_found' },
      }),
      'data: [DONE]\n\n',
    ])));

    const result = await sendChatStream('What is the system status?', { model: 'niblit' }, {});

    expect(result.toolTrace).toEqual([
      { tool_call_id: 'chat_tool_1', tool: 'runtime_status', status: 'success', duration_ms: 4.2 },
    ]);
    expect(result.workCycle).toMatchObject({
      cycle_id: 'task-1', cycles_run: 1, status: 'completed', stop_reason: 'evidence_found',
    });
  });

  it('surfaces an error frame instead of returning a reply', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sseStream([
      data({ type: 'error', code: 'upstream_error', message: 'provider exploded' }),
      data({ type: 'done', streaming: false, error: true }),
      'data: [DONE]\n\n',
    ])));

    await expect(sendChatStream('hi', { model: 'qwen2.5-coder:3b' }, {})).rejects.toThrow('provider exploded');
  });
});
