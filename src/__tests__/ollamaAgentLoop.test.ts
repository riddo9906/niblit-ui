import { describe, expect, it, vi } from 'vitest';
import { normalizeStreamToolCalls } from '../components/OllamaAgenticWorkspace';
import { recordTaskMemoryOutcome } from '../services/ollamaAgenticWorkspaceApi';
import {
  advanceTaskPhase,
  appendToolResultMessage,
  buildUnifiedDiffPreview,
  resolveActiveMemorySet,
  sha256Hex,
  stepStreamAccumulator,
  type AgentTaskNode,
  type ChatMessage,
  type MemoryCandidate,
} from '../services/ollamaAgentLoop';

describe('Ollama agent stream accumulator & task helpers', () => {
  it('accumulates thinking and content deltas across chunks without dropping prior text', () => {
    const s1 = stepStreamAccumulator(
      { thinking: '', content: '', toolCalls: [] },
      { thinkingDelta: 'Inspecting ' },
    );
    const s2 = stepStreamAccumulator(s1, {
      thinkingDelta: 'files.',
      contentDelta: 'Found ',
    });
    const s3 = stepStreamAccumulator(s2, {
      contentDelta: 'match.',
      toolCall: { id: 'tc-1', name: 'workspace_read', arguments: { path: 'src/App.tsx' } },
    });

    expect(s3.thinking).toBe('Inspecting files.');
    expect(s3.content).toBe('Found match.');
    expect(s3.toolCalls).toHaveLength(1);
    expect(s3.toolCalls[0].name).toBe('workspace_read');
  });

  it('produces a deterministic 64-character SHA-256 hex digest and unified diff', async () => {
    const digest = await sha256Hex({ workspace_root: 'D:\\NiblitAIOS', phase: 'inspect' });
    expect(digest).toMatch(/^[0-9a-f]{64}$/);

    const diff = buildUnifiedDiffPreview('src/sample.ts', 'const x = 1;', 'const x = 2;');
    expect(diff).toContain('--- a/src/sample.ts');
    expect(diff).toContain('+++ b/src/sample.ts');
    expect(diff).toContain('-const x = 1;');
    expect(diff).toContain('+const x = 2;');
  });

  it('appends tool result messages with role="tool" and tool_name for multi-turn history', () => {
    const base: ChatMessage[] = [
      { role: 'user', content: 'Inspect status' },
      {
        role: 'assistant',
        content: '',
        thinking: 'Checking endpoint',
        tool_calls: [{ id: 'c1', function: { name: 'niblit_system_status', arguments: {} } }],
      },
    ];
    const next = appendToolResultMessage(base, 'niblit_system_status', { ok: true, mode: 'paper' });
    expect(next).toHaveLength(3);
    expect(next[2]).toEqual({
      role: 'tool',
      tool_name: 'niblit_system_status',
      content: '{"ok":true,"mode":"paper"}',
    });
  });

  it('resolves derivative memory dispositions across new, conflict, supersede, and duplicate', () => {
    const initial: MemoryCandidate[] = [
      { key: 'mem:old', summary: 'Old note', disposition: 'new' },
      { key: 'mem:keep', summary: 'Kept note', disposition: 'new' },
    ];

    const afterDuplicate = resolveActiveMemorySet(initial, {
      key: 'mem:old',
      summary: 'Old note duplicate',
      disposition: 'duplicate',
    });
    expect(afterDuplicate).toEqual(initial);

    const afterConflict = resolveActiveMemorySet(afterDuplicate, {
      key: 'mem:conflict',
      summary: 'Conflicting observation',
      disposition: 'conflict',
    });
    expect(afterConflict.some((m) => m.key === 'mem:conflict' && m.disposition === 'conflict')).toBe(true);

    const afterSupersede = resolveActiveMemorySet(afterConflict, {
      key: 'mem:new',
      summary: 'Supersedes old note',
      disposition: 'supersede',
      supersedesKey: 'mem:old',
    });
    expect(afterSupersede.some((m) => m.key === 'mem:old')).toBe(false);
    expect(afterSupersede.some((m) => m.key === 'mem:new' && m.disposition === 'supersede')).toBe(true);
    expect(afterSupersede.some((m) => m.key === 'mem:keep')).toBe(true);
  });

  it('progresses task phases through plan -> inspect -> propose_edit -> verify -> record_memory', () => {
    let task: AgentTaskNode = {
      id: 't-1',
      title: 'Governed task',
      phase: 'plan',
      workspaceRoot: 'D:\\NiblitAIOS\\repositories\\niblit-ui',
      argsSha256: 'abc123',
      status: 'pending',
    };

    task = advanceTaskPhase(task, true);
    expect(task.phase).toBe('inspect');
    task = advanceTaskPhase(task, true);
    expect(task.phase).toBe('propose_edit');
    task = advanceTaskPhase(task, true);
    expect(task.phase).toBe('verify');

    const failed = advanceTaskPhase(task, false);
    expect(failed.status).toBe('failed');

    task = advanceTaskPhase(task, true);
    expect(task.phase).toBe('record_memory');
    task = advanceTaskPhase(task, true);
    expect(task.phase).toBe('record_memory');
    expect(task.status).toBe('completed');
  });

  it('normalizes streamed tool calls, parses JSON string args, and redacts sensitive keys', () => {
    const normalized = normalizeStreamToolCalls(
      [
        {
          id: 'call-1',
          function: {
            name: 'hydrate_memory_skills',
            arguments: '{"query":"niblit","api_key":"secret-value","path":"src/App.tsx"}',
          },
        },
      ],
      'sess-42',
    );
    expect(normalized).toEqual([
      {
        id: 'call-1',
        name: 'hydrate_memory_skills',
        arguments: {
          query: 'niblit',
          api_key: '[REDACTED]',
          path: 'src/App.tsx',
        },
      },
    ]);
  });

  it('persists record_memory session notes when Core endpoint succeeds and falls back cleanly when offline', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ disposition: 'supersede', detail: 'Recorded to Core memory' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    const onlineRes = await recordTaskMemoryOutcome({
      candidate: { key: 'task:1', summary: 'Completed task 1', disposition: 'new' },
      workspaceRoot: 'D:\\NiblitAIOS\\repositories\\niblit-ui',
      argsSha256: 'deadbeef'.repeat(8),
    });
    expect(onlineRes.persisted).toBe(true);
    expect(onlineRes.disposition).toBe('supersede');

    fetchMock.mockRejectedValueOnce(new Error('Network down'));
    const offlineRes = await recordTaskMemoryOutcome({
      candidate: { key: 'task:2', summary: 'Offline session note', disposition: 'new' },
      workspaceRoot: 'D:\\NiblitAIOS\\repositories\\niblit-ui',
      argsSha256: 'cafebabe'.repeat(8),
    });
    expect(offlineRes.persisted).toBe(false);
    expect(offlineRes.disposition).toBe('new');
    expect(offlineRes.statusNote).toContain('task:2');

    fetchMock.mockRestore();
  });
});
