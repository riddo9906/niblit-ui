export type TaskPhase = 'plan' | 'inspect' | 'propose_edit' | 'verify' | 'record_memory';

export type DerivativeDisposition = 'new' | 'conflict' | 'supersede' | 'duplicate';

export interface AgentToolCallSpec {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface AgentTaskNode {
  id: string;
  title: string;
  phase: TaskPhase;
  workspaceRoot: string;
  argsSha256: string;
  status: 'pending' | 'running' | 'awaiting_approval' | 'completed' | 'failed';
  unifiedDiff?: string;
}

export interface StreamAccumulatorState {
  thinking: string;
  content: string;
  toolCalls: AgentToolCallSpec[];
}

export interface OllamaRuntimeOptions {
  endpoint: string;
  model: string;
  keepAlive: string;
  numCtx: number;
  /** Ollama only: how many layers go on the GPU. 0 runs on the CPU. */
  numGpu?: number | null;
  temperature: number;
  formatMode: 'text' | 'json' | 'schema';
  jsonSchemaText: string;
}

export interface MemoryHydrationItem {
  id: string;
  sourceDocId?: string;
  content: string;
  memoryType: string;
  disposition: DerivativeDisposition;
  score?: number;
  pinned: boolean;
}

export interface SkillPackSummary {
  name: string;
  description: string;
  source: string;
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  thinking?: string;
  tool_name?: string;
  tool_calls?: Array<{
    id?: string;
    function: { name: string; arguments: Record<string, unknown> | string };
  }>;
}

export interface MemoryCandidate {
  key: string;
  summary: string;
  disposition: DerivativeDisposition;
  supersedesKey?: string;
}

const TASK_PHASE_ORDER: TaskPhase[] = [
  'plan',
  'inspect',
  'propose_edit',
  'verify',
  'record_memory',
];

export async function sha256Hex(payload: unknown): Promise<string> {
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('');
}

export function stepStreamAccumulator(
  prev: StreamAccumulatorState,
  chunk: {
    thinkingDelta?: string;
    contentDelta?: string;
    toolCall?: AgentToolCallSpec;
  },
): StreamAccumulatorState {
  const nextToolCalls = chunk.toolCall
    ? prev.toolCalls.some((existing) => existing.id === chunk.toolCall?.id && chunk.toolCall.id)
      ? prev.toolCalls
      : [...prev.toolCalls, chunk.toolCall]
    : prev.toolCalls;
  return {
    thinking: prev.thinking + (chunk.thinkingDelta ?? ''),
    content: prev.content + (chunk.contentDelta ?? ''),
    toolCalls: nextToolCalls,
  };
}

export interface MemoryCandidate {
  key: string;
  summary: string;
  disposition: DerivativeDisposition;
  supersedesKey?: string;
}

export function resolveActiveMemorySet(
  existing: MemoryCandidate[],
  incoming: MemoryCandidate,
): MemoryCandidate[] {
  if (incoming.disposition === 'duplicate') {
    return existing;
  }
  if (incoming.disposition === 'supersede' && incoming.supersedesKey) {
    const filtered = existing.filter((item) => item.key !== incoming.supersedesKey && item.key !== incoming.key);
    return [...filtered, incoming];
  }
  return [...existing.filter((item) => item.key !== incoming.key), incoming];
}

export function buildUnifiedDiffPreview(
  filePath: string,
  originalText: string,
  proposedText: string,
): string {
  const beforeLines = originalText.split(/\r?\n/);
  const afterLines = proposedText.split(/\r?\n/);
  const header = [
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -1,${beforeLines.length} +1,${afterLines.length} @@`,
  ];
  const maxLen = Math.max(beforeLines.length, afterLines.length);
  const body: string[] = [];
  for (let i = 0; i < maxLen; i += 1) {
    const prevLine = beforeLines[i];
    const nextLine = afterLines[i];
    if (prevLine === nextLine && prevLine !== undefined) {
      body.push(` ${prevLine}`);
    } else {
      if (prevLine !== undefined) body.push(`-${prevLine}`);
      if (nextLine !== undefined) body.push(`+${nextLine}`);
    }
  }
  return [...header, ...body].join('\n');
}

export function appendToolResultMessage(
  messages: ChatMessage[],
  toolName: string,
  resultPayload: unknown,
): ChatMessage[] {
  const serialized =
    typeof resultPayload === 'string' ? resultPayload : JSON.stringify(resultPayload);
  return [
    ...messages,
    {
      role: 'tool',
      tool_name: toolName,
      content: serialized,
    },
  ];
}

export function advanceTaskPhase(task: AgentTaskNode, verified: boolean): AgentTaskNode {
  if (!verified) {
    return { ...task, status: 'failed' };
  }
  const idx = TASK_PHASE_ORDER.indexOf(task.phase);
  if (idx < 0 || idx === TASK_PHASE_ORDER.length - 1) {
    return { ...task, phase: 'record_memory', status: 'completed' };
  }
  return {
    ...task,
    phase: TASK_PHASE_ORDER[idx + 1],
    status: 'pending',
  };
}
