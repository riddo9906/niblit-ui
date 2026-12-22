import { describe, expect, it, vi } from 'vitest';

vi.mock('../services/ollamaAgenticWorkspaceApi', () => ({ streamOllamaChat: vi.fn() }));

import { defaultSwarm, runTask, type EngineTraceEntry } from '../services/localModelEngine';
import type { OllamaRuntimeOptions } from '../services/ollamaAgentLoop';
import { streamOllamaChat } from '../services/ollamaAgenticWorkspaceApi';

const runtime: OllamaRuntimeOptions = {
  endpoint: 'http://127.0.0.1:11435',
  model: 'qwen3:8b',
  keepAlive: '5m',
  numCtx: 8192,
  numGpu: null,
  temperature: 0.2,
  formatMode: 'text',
  jsonSchemaText: '',
};

type Frame = Record<string, unknown>;
type MockStream = (options: OllamaRuntimeOptions, messages: unknown, sessionId: string, onFrame: (frame: Frame) => void) => Promise<void>;

const OOM =
  'llama-server reported out-of-memory during startup: failed to allocate Vulkan0 buffer of size 134217728: failed to allocate buffer for kv cache';

function mockStream(handler: MockStream) {
  (streamOllamaChat as unknown as { mockImplementation: (fn: MockStream) => void }).mockImplementation(handler);
}

/** An 8B model on an 8 GB card cannot hold a big context while other servers
 * already use the GPU. The task must still finish, not fail. */
describe('out-of-memory recovery', () => {
  it('retries at half the context and reports it', async () => {
    const contexts: number[] = [];
    mockStream(async (options, _messages, _sessionId, onFrame) => {
      contexts.push(options.numCtx);
      if (options.numCtx > 4096) {
        onFrame({ sessionId: 't', thinkingDelta: '', contentDelta: '', done: true, model: options.model, endpoint: options.endpoint, error: OOM });
        return;
      }
      onFrame({ sessionId: 't', thinkingDelta: '', contentDelta: 'answer at a smaller context', done: true, model: options.model, endpoint: options.endpoint });
    });

    const trace: EngineTraceEntry[] = [];
    const result = await runTask({
      runtime,
      swarm: defaultSwarm(),
      messages: [{ role: 'user', content: 'explain the ALE cycle' }],
      onTrace: (entry) => trace.push(entry),
    });

    expect(contexts).toEqual([8192, 4096]);
    expect(result.text).toContain('answer at a smaller context');
    const last = trace[trace.length - 1];
    expect(last.status).toBe('completed');
    expect(last.note).toContain('ran out of GPU memory');
  });

  it('falls back to the CPU when the GPU has no room at all', async () => {
    const calls: Array<{ numCtx: number; numGpu: number | null | undefined }> = [];
    mockStream(async (options, _messages, _sessionId, onFrame) => {
      calls.push({ numCtx: options.numCtx, numGpu: options.numGpu });
      if (options.numGpu === 0) {
        onFrame({ sessionId: 't', thinkingDelta: '', contentDelta: 'answer from the CPU', done: true, model: options.model, endpoint: options.endpoint });
        return;
      }
      onFrame({ sessionId: 't', thinkingDelta: '', contentDelta: '', done: true, model: options.model, endpoint: options.endpoint, error: OOM });
    });

    const trace: EngineTraceEntry[] = [];
    const result = await runTask({
      runtime,
      swarm: defaultSwarm(),
      messages: [{ role: 'user', content: 'explain the ALE cycle' }],
      onTrace: (entry) => trace.push(entry),
    });

    expect(calls).toEqual([
      { numCtx: 8192, numGpu: null },
      { numCtx: 4096, numGpu: null },
      { numCtx: 4096, numGpu: 0 },
    ]);
    expect(result.text).toContain('answer from the CPU');
    expect(trace[trace.length - 1].note).toContain('ran on the CPU');
  });

  it('does not retry when the failure is not about memory', async () => {
    const contexts: number[] = [];
    mockStream(async (options, _messages, _sessionId, onFrame) => {
      contexts.push(options.numCtx);
      onFrame({ sessionId: 't', thinkingDelta: '', contentDelta: '', done: true, model: options.model, endpoint: options.endpoint, error: 'model not found' });
    });

    await expect(
      runTask({ runtime, swarm: defaultSwarm(), messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toThrow('model not found');
    expect(contexts).toEqual([8192]);
  });
});
