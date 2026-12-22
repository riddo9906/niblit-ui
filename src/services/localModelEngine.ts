import { streamOllamaChat, type OllamaStreamFrame } from './ollamaAgenticWorkspaceApi';
import type { OllamaRuntimeOptions } from './ollamaAgentLoop';

/** One way to run a task: straight at one model, or across a small team of
 * models that plan, work and then merge their answers. */
export type EngineMode = 'single' | 'swarm';

export type SwarmRole = 'planner' | 'worker' | 'synthesizer';

export interface SwarmMember {
  id: string;
  endpoint: string;
  model: string;
  role: SwarmRole;
}

export interface SwarmConfig {
  enabled: boolean;
  strategy: 'parallel' | 'sequential';
  members: SwarmMember[];
}

export interface EngineToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface EngineTraceEntry {
  id: string;
  stage: 'single' | 'plan' | 'worker' | 'synthesis';
  role: SwarmRole | 'single';
  model: string;
  endpoint: string;
  status: 'running' | 'completed' | 'failed';
  startedAt: string;
  durationMs?: number;
  characters?: number;
  note?: string;
}

export interface TaskRunResult {
  text: string;
  thinking: string;
  model: string;
  endpoint: string;
  toolCalls: EngineToolCall[];
  mode: EngineMode;
}

export interface RunTaskParams {
  runtime: OllamaRuntimeOptions;
  swarm: SwarmConfig;
  messages: Array<Record<string, unknown>>;
  onDelta?: (delta: { content: string; thinking: string }) => void;
  onTrace?: (entry: EngineTraceEntry) => void;
  isCancelled?: () => boolean;
}

export function defaultSwarm(): SwarmConfig {
  return { enabled: false, strategy: 'parallel', members: [] };
}

/** The planner plans, the synthesizer writes the last answer, and every other
 * member works on the task itself. */
export function planSwarm(members: SwarmMember[]): {
  planner: SwarmMember | null;
  workers: SwarmMember[];
  synthesizer: SwarmMember | null;
} {
  const planner = members.find((member) => member.role === 'planner') ?? members[0] ?? null;
  const synthesizer = members.find((member) => member.role === 'synthesizer') ?? planner;
  const workers = members.filter((member) => member.id !== synthesizer?.id);
  return { planner, workers, synthesizer };
}

/** Keeps the members usable after an endpoint or model disappears. */
export function pruneSwarm(members: SwarmMember[], available: Set<string>): SwarmMember[] {
  return members.filter((member) => available.has(`${member.endpoint}|${member.model}`));
}

function runtimeFor(base: OllamaRuntimeOptions, member: SwarmMember): OllamaRuntimeOptions {
  // Workers stay cool: creative tiny models invent more than they solve.
  return { ...base, endpoint: member.endpoint, model: member.model, temperature: Math.min(base.temperature, 0.2) };
}

function toToolCalls(raw: OllamaStreamFrame['toolCalls'], sessionId: string): EngineToolCall[] {
  if (!Array.isArray(raw) || raw.length === 0) return [];
  return raw.map((call, index) => {
    const name = call.function?.name || call.name || `tool_${index}`;
    const argumentsValue = call.function?.arguments ?? call.arguments ?? {};
    let parsed: Record<string, unknown> = {};
    if (typeof argumentsValue === 'string') {
      try {
        const value = JSON.parse(argumentsValue) as unknown;
        parsed = value && typeof value === 'object' ? (value as Record<string, unknown>) : {};
      } catch {
        parsed = { raw_arguments: argumentsValue };
      }
    } else if (argumentsValue && typeof argumentsValue === 'object') {
      parsed = argumentsValue as Record<string, unknown>;
    }
    return { id: call.id || `${sessionId}-call-${index}`, name, arguments: parsed };
  });
}

interface StreamRun {
  text: string;
  thinking: string;
  toolCalls: EngineToolCall[];
  error: string | null;
  /** What changed on a retry, in plain words. Null when nothing was retried. */
  note: string | null;
}

async function streamAttempt(
  options: OllamaRuntimeOptions,
  messages: Array<Record<string, unknown>>,
  sessionId: string,
  onDelta: RunTaskParams['onDelta'],
  isCancelled: () => boolean,
): Promise<StreamRun> {
  let text = '';
  let thinking = '';
  const toolCalls: EngineToolCall[] = [];
  let error: string | null = null;

  await streamOllamaChat(options, messages, sessionId, (frame) => {
    if (frame.error) error = frame.error;
    if (isCancelled()) return;
    if (frame.thinkingDelta) thinking += frame.thinkingDelta;
    if (frame.contentDelta) text += frame.contentDelta;
    if (frame.toolCalls?.length) {
      const parsed = toToolCalls(frame.toolCalls, sessionId);
      toolCalls.push(...parsed.filter((call) => !toolCalls.some((existing) => existing.id === call.id)));
    }
    if (onDelta && (frame.contentDelta || frame.thinkingDelta)) {
      onDelta({ content: frame.contentDelta ?? '', thinking: frame.thinkingDelta ?? '' });
    }
  });

  return { text, thinking, toolCalls, error, note: null };
}

/** A bigger context needs more GPU memory. When the model runs out, two retries
 * are better than a dead end: a smaller context, then the CPU. */
function isMemoryPressure(message: string): boolean {
  return /out-of-memory|out of memory|failed to allocate|unable to allocate/i.test(message);
}

const SMALLEST_RETRY_CTX = 2048;

async function streamOnce(
  options: OllamaRuntimeOptions,
  messages: Array<Record<string, unknown>>,
  sessionId: string,
  onDelta: RunTaskParams['onDelta'],
  isCancelled: () => boolean,
): Promise<StreamRun> {
  const first = await streamAttempt(options, messages, sessionId, onDelta, isCancelled);
  if (!first.error || !isMemoryPressure(first.error)) return first;

  const smaller = Math.max(SMALLEST_RETRY_CTX, Math.floor(options.numCtx / 2));
  const steps: Array<{ options: OllamaRuntimeOptions; note: string }> = [];
  if (options.numCtx > smaller) {
    steps.push({
      options: { ...options, numCtx: smaller },
      note: `The model ran out of GPU memory at num_ctx ${options.numCtx}, so it retried at ${smaller}.`,
    });
  }
  steps.push({
    options: { ...options, numCtx: smaller, numGpu: 0 },
    note: `The GPU had no room for this model, so it ran on the CPU instead. That is slower.`,
  });

  const notes: string[] = [];
  let last = first;
  for (const [index, step] of steps.entries()) {
    const attempt = await streamAttempt(step.options, messages, `${sessionId}-retry-${index}`, onDelta, isCancelled);
    notes.push(step.note);
    last = attempt;
    if (!attempt.error || !isMemoryPressure(attempt.error)) {
      return { ...attempt, note: notes.join(' ') };
    }
  }
  return { ...last, note: notes.join(' ') };
}

const MIN_DRAFT_CHARACTERS = 80;

/** A very short or repetitive draft is noise from a tiny model. It is dropped
 * instead of being merged into the answer. */
export function isUsableDraft(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < MIN_DRAFT_CHARACTERS) return false;
  const words = trimmed.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length < 12) return false;
  const counts = new Map<string, number>();
  for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
  const mostFrequent = Math.max(...counts.values());
  return mostFrequent / words.length < 0.4;
}

const PLANNER_INSTRUCTION =
  'You are the planner of a small team of local models. Read the user request and reply with a short numbered plan, at most 120 words. ' +
  'Name the files, commands or facts that matter. Do not write the final answer.';

const WORKER_INSTRUCTION =
  'You are one worker on a small team of local models. Solve the task yourself, following the plan where it helps. ' +
  'Answer directly and keep any code complete. Do not mention the team. ' +
  'State only what you are sure of. If you do not know a fact, write that you do not know it. ' +
  'Do not invent file names, numbers, versions or events.';

const SYNTHESIZER_INSTRUCTION =
  'You are the synthesizer of a small team of local models. Merge the drafts into one clear answer for the user. ' +
  'Use only facts that appear in the drafts. Do not add facts, names, numbers or events that are not there. ' +
  'Keep code blocks intact. If the drafts disagree, say so in one short line and give the answer you trust most. ' +
  'Do not mention the team.';

export async function runTask(params: RunTaskParams): Promise<TaskRunResult> {
  const { runtime, swarm, messages } = params;
  const isCancelled = params.isCancelled ?? (() => false);
  const traces: EngineTraceEntry[] = [];
  const trace = (entry: EngineTraceEntry) => {
    traces.push(entry);
    params.onTrace?.(entry);
  };
  const stamp = () => new Date().toISOString();

  if (!swarm.enabled || swarm.members.length === 0) {
    const started = Date.now();
    const entry: EngineTraceEntry = {
      id: `trace-${started}-single`,
      stage: 'single',
      role: 'single',
      model: runtime.model,
      endpoint: runtime.endpoint,
      status: 'running',
      startedAt: stamp(),
    };
    trace(entry);
    const result = await streamOnce(runtime, messages, `single-${started}`, params.onDelta, isCancelled);
    trace({
      ...entry,
      status: result.error ? 'failed' : 'completed',
      durationMs: Date.now() - started,
      characters: result.text.length,
      note: result.note ?? result.error ?? undefined,
    });
    if (result.error && !result.text) throw new Error(result.note ?? result.error);
    return {
      text: result.text,
      thinking: result.thinking,
      model: runtime.model,
      endpoint: runtime.endpoint,
      toolCalls: result.toolCalls,
      mode: 'single',
    };
  }

  const { planner, workers, synthesizer } = planSwarm(swarm.members);
  if (!synthesizer) {
    throw new Error('The swarm has no usable member. Pick at least one model.');
  }

  let plan = '';
  if (planner && !isCancelled()) {
    const started = Date.now();
    const entry: EngineTraceEntry = {
      id: `trace-${started}-plan`,
      stage: 'plan',
      role: 'planner',
      model: planner.model,
      endpoint: planner.endpoint,
      status: 'running',
      startedAt: stamp(),
    };
    trace(entry);
    try {
      const planned = await streamOnce(
        runtimeFor(runtime, planner),
        [...messages, { role: 'system', content: PLANNER_INSTRUCTION }],
        `plan-${started}`,
        undefined,
        isCancelled,
      );
      plan = planned.text.trim();
      trace({
        ...entry,
        status: planned.error && !plan ? 'failed' : 'completed',
        durationMs: Date.now() - started,
        characters: plan.length,
        note: planned.note ?? planned.error ?? undefined,
      });
    } catch (error) {
      trace({ ...entry, status: 'failed', durationMs: Date.now() - started, note: error instanceof Error ? error.message : String(error) });
    }
  }

  const workerMessages = (): Array<Record<string, unknown>> => [
    ...messages,
    { role: 'system', content: plan ? `${WORKER_INSTRUCTION}\n\nPlan from the planner:\n${plan}` : WORKER_INSTRUCTION },
  ];

  const runWorker = async (member: SwarmMember) => {
    const started = Date.now();
    const entry: EngineTraceEntry = {
      id: `trace-${started}-${member.id}`,
      stage: 'worker',
      role: 'worker',
      model: member.model,
      endpoint: member.endpoint,
      status: 'running',
      startedAt: stamp(),
    };
    trace(entry);
    try {
      const draft = await streamOnce(runtimeFor(runtime, member), workerMessages(), `worker-${started}`, undefined, isCancelled);
      trace({
        ...entry,
        status: draft.error && !draft.text ? 'failed' : 'completed',
        durationMs: Date.now() - started,
        characters: draft.text.length,
        note: draft.note ?? draft.error ?? undefined,
      });
      return { member, text: draft.text.trim(), error: draft.error, note: draft.note };
    } catch (error) {
      const note = error instanceof Error ? error.message : String(error);
      trace({ ...entry, status: 'failed', durationMs: Date.now() - started, note });
      return { member, text: '', error: note, note: null };
    }
  };

  const drafts = swarm.strategy === 'sequential'
    ? await workers.reduce<Promise<Array<{ member: SwarmMember; text: string; error: string | null }>>>(
        async (previous, member) => [...(await previous), await runWorker(member)],
        Promise.resolve([]),
      )
    : await Promise.all(workers.map(runWorker));

  const usable = drafts.filter((draft) => isUsableDraft(draft.text));
  if (usable.length === 0 && !isCancelled()) {
    // One more chance with the synthesizer alone, so a broken worker line does
    // not lose the task.
    const started = Date.now();
    const entry: EngineTraceEntry = {
      id: `trace-${started}-fallback`,
      stage: 'synthesis',
      role: 'synthesizer',
      model: synthesizer.model,
      endpoint: synthesizer.endpoint,
      status: 'running',
      startedAt: stamp(),
      note: 'No worker returned text; the synthesizer answered alone.',
    };
    trace(entry);
    const result = await streamOnce(runtimeFor(runtime, synthesizer), messages, `fallback-${started}`, params.onDelta, isCancelled);
    trace({ ...entry, status: result.error && !result.text ? 'failed' : 'completed', durationMs: Date.now() - started, characters: result.text.length });
    return {
      text: result.text,
      thinking: result.thinking,
      model: synthesizer.model,
      endpoint: synthesizer.endpoint,
      toolCalls: result.toolCalls,
      mode: 'swarm',
    };
  }

  const started = Date.now();
  const entry: EngineTraceEntry = {
    id: `trace-${started}-synth`,
    stage: 'synthesis',
    role: 'synthesizer',
    model: synthesizer.model,
    endpoint: synthesizer.endpoint,
    status: 'running',
    startedAt: stamp(),
  };
  trace(entry);

  const draftBlock = usable
    .map((draft) => `Draft from ${draft.member.model}:\n${draft.text}`)
    .join('\n\n---\n\n');
  const synthesisMessages: Array<Record<string, unknown>> = [
    ...messages,
    {
      role: 'system',
      content: `${SYNTHESIZER_INSTRUCTION}\n\n${plan ? `Plan:\n${plan}\n\n` : ''}Drafts to merge:\n${draftBlock}`,
    },
  ];

  const final = await streamOnce(runtimeFor(runtime, synthesizer), synthesisMessages, `synth-${started}`, params.onDelta, isCancelled);
  trace({
    ...entry,
    status: final.error && !final.text ? 'failed' : 'completed',
    durationMs: Date.now() - started,
    characters: final.text.length,
    note: final.note ?? final.error ?? undefined,
  });

  const fallbackText = usable[0]?.text ?? '';
  return {
    text: final.text.trim() || fallbackText,
    thinking: final.thinking,
    model: synthesizer.model,
    endpoint: synthesizer.endpoint,
    toolCalls: final.toolCalls,
    mode: 'swarm',
  };
}
