import { describe, expect, it, vi } from 'vitest';

vi.mock('../services/ollamaAgenticWorkspaceApi', () => ({
  streamOllamaChat: vi.fn(async (options: { model: string; endpoint: string }, _messages: unknown, _sessionId: string, onFrame: (frame: unknown) => void) => {
    onFrame({ sessionId: 't', thinkingDelta: '', contentDelta: `answer from ${options.model}`, done: false, model: options.model, endpoint: options.endpoint });
    onFrame({ sessionId: 't', thinkingDelta: '', contentDelta: '', done: true, model: options.model, endpoint: options.endpoint });
  }),
}));

import { defaultSwarm, isUsableDraft, planSwarm, pruneSwarm, runTask, type EngineTraceEntry, type SwarmMember } from '../services/localModelEngine';
import type { OllamaRuntimeOptions } from '../services/ollamaAgentLoop';

const runtime: OllamaRuntimeOptions = {
  endpoint: 'http://127.0.0.1:8766/v1',
  model: 'qwen2.5-coder-3b',
  keepAlive: '5m',
  numCtx: 4096,
  temperature: 0.2,
  formatMode: 'text',
  jsonSchemaText: '',
};

const members: SwarmMember[] = [
  { id: 'a|small', endpoint: 'http://127.0.0.1:8773/v1', model: 'small', role: 'planner' },
  { id: 'b|medium', endpoint: 'http://127.0.0.1:8774/v1', model: 'medium', role: 'worker' },
  { id: 'c|big', endpoint: 'http://127.0.0.1:8766/v1', model: 'big', role: 'synthesizer' },
];

/** The store replaces a running entry with its finished copy, so the latest
 * entry for each id is the state the user sees. */
function latestById(trace: EngineTraceEntry[]): EngineTraceEntry[] {
  const byId = new Map<string, EngineTraceEntry>();
  for (const entry of trace) byId.set(entry.id, entry);
  return [...byId.values()];
}

describe('swarm roles', () => {
  it('picks one planner, one synthesizer and the rest as workers', () => {
    const plan = planSwarm(members);
    expect(plan.planner?.model).toBe('small');
    expect(plan.synthesizer?.model).toBe('big');
    expect(plan.workers.map((member) => member.model)).toEqual(['small', 'medium']);
  });

  it('falls back to the first member when no role is set', () => {
    const plain: SwarmMember[] = [
      { id: 'a|one', endpoint: 'e', model: 'one', role: 'worker' },
      { id: 'b|two', endpoint: 'e', model: 'two', role: 'worker' },
    ];
    const plan = planSwarm(plain);
    expect(plan.planner?.model).toBe('one');
    expect(plan.synthesizer?.model).toBe('one');
  });

  it('drops members whose model is gone', () => {
    const kept = pruneSwarm(members, new Set(['http://127.0.0.1:8774/v1|medium']));
    expect(kept.map((member) => member.model)).toEqual(['medium']);
  });

  it('is off by default', () => {
    expect(defaultSwarm().enabled).toBe(false);
    expect(defaultSwarm().members).toEqual([]);
  });
});

describe('draft quality', () => {
  it('drops a very short draft', () => {
    expect(isUsableDraft('ok')).toBe(false);
    expect(isUsableDraft('draft from small')).toBe(false);
  });

  it('drops a draft that repeats one word', () => {
    expect(isUsableDraft('the '.repeat(40).trim())).toBe(false);
  });

  it('keeps a normal draft', () => {
    expect(
      isUsableDraft(
        'The ALE cycle reads a document, extracts evidence, binds a task, updates memory and records the result for the next cycle.',
      ),
    ).toBe(true);
  });
});

describe('runTask', () => {
  it('runs one model directly when the swarm is off', async () => {
    const trace: EngineTraceEntry[] = [];
    const result = await runTask({
      runtime,
      swarm: defaultSwarm(),
      messages: [{ role: 'user', content: 'hello' }],
      onTrace: (entry) => trace.push(entry),
    });
    expect(result.mode).toBe('single');
    expect(result.text).toContain('qwen2.5-coder-3b');
    expect(latestById(trace).map((entry) => entry.stage)).toEqual(['single']);
    expect(latestById(trace)[0].status).toBe('completed');
  });

  it('plans, works and synthesizes across the swarm', async () => {
    const trace: EngineTraceEntry[] = [];
    const deltas: string[] = [];
    const result = await runTask({
      runtime,
      swarm: { enabled: true, strategy: 'parallel', members },
      messages: [{ role: 'user', content: 'write a function' }],
      onTrace: (entry) => trace.push(entry),
      onDelta: (delta) => deltas.push(delta.content),
    });
    expect(result.mode).toBe('swarm');
    expect(result.model).toBe('big');
    expect(result.text).toContain('answer from big');
    const stages = latestById(trace).map((entry) => entry.stage);
    expect(stages).toContain('plan');
    expect(stages).toContain('worker');
    expect(stages).toContain('synthesis');
    expect(latestById(trace).every((entry) => entry.status === 'completed')).toBe(true);
    expect(deltas.length).toBeGreaterThan(0);
  });

  it('keeps a worker answer when synthesis returns nothing', async () => {
    const { streamOllamaChat } = await import('../services/ollamaAgenticWorkspaceApi');
    (streamOllamaChat as unknown as { mockImplementation: (fn: unknown) => void }).mockImplementation(
      async (options: { model: string; endpoint: string }, _messages: unknown, _sessionId: string, onFrame: (frame: unknown) => void) => {
        const text =
          options.model === 'big'
            ? ''
            : `draft from ${options.model}. ` + 'A useful long draft. '.repeat(4);
        onFrame({ sessionId: 't', thinkingDelta: '', contentDelta: text, done: true, model: options.model, endpoint: options.endpoint });
      },
    );
    const result = await runTask({
      runtime,
      swarm: { enabled: true, strategy: 'sequential', members },
      messages: [{ role: 'user', content: 'task' }],
    });
    expect(result.text).toMatch(/draft from (small|medium)/);
  });
});
