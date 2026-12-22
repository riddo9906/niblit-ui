import { useSyncExternalStore } from 'react';
import type { OllamaRuntimeOptions } from '../services/ollamaAgentLoop';
import {
  MODEL_ENDPOINTS,
  probeEndpoint,
  reachableModels,
  type EndpointInventory,
} from '../services/modelCatalog';
import {
  pruneSwarm,
  runTask,
  type EngineTraceEntry,
  type SwarmConfig,
  type SwarmMember,
  type SwarmRole,
  type TaskRunResult,
} from '../services/localModelEngine';

/** One shared state for the coding workspace and the chat composer, so the model
 * you pick in the workspace is the model the Send stream button uses. */
export interface LocalRuntimeState {
  runtime: OllamaRuntimeOptions;
  inventory: EndpointInventory[];
  probing: boolean;
  swarm: SwarmConfig;
  trace: EngineTraceEntry[];
  streaming: boolean;
  error: string;
  lastResult: { model: string; mode: string; characters: number; toolCalls: number } | null;
}

const initialState: LocalRuntimeState = {
  runtime: {
    endpoint: 'http://127.0.0.1:8766/v1',
    model: '',
    keepAlive: '5m',
    // 4096 fits the 8 GB card. A bigger value can push an 8B model out of VRAM.
    numCtx: 4096,
    numGpu: null,
    temperature: 0.2,
    formatMode: 'text',
    jsonSchemaText: '{\n  "type": "object",\n  "properties": { "summary": { "type": "string" } }\n}',
  },
  inventory: [],
  probing: false,
  swarm: { enabled: false, strategy: 'parallel', members: [] },
  trace: [],
  streaming: false,
  error: '',
  lastResult: null,
};

let state: LocalRuntimeState = initialState;
const listeners = new Set<() => void>();
let cancelRequested = false;

function emit() {
  for (const listener of listeners) listener();
}

function setState(patch: Partial<LocalRuntimeState>) {
  state = { ...state, ...patch };
  emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function snapshot(): LocalRuntimeState {
  return state;
}

export function useLocalRuntime(): LocalRuntimeState {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}

export function getLocalRuntime(): LocalRuntimeState {
  return state;
}

export function modelsOnEndpoint(endpointUrl: string): string[] {
  return state.inventory.find((entry) => entry.url === endpointUrl)?.models ?? [];
}

/** Probe every local endpoint and keep only models that really exist. */
export async function refreshLocalModels(): Promise<EndpointInventory[]> {
  setState({ probing: true });
  const inventory = await Promise.all(MODEL_ENDPOINTS.map((endpoint) => probeEndpoint(endpoint)));
  const active = inventory.find((entry) => entry.url === state.runtime.endpoint);
  const models = active?.models ?? [];
  const model = models.includes(state.runtime.model) ? state.runtime.model : models[0] ?? '';
  const available = new Set(reachableModels(inventory).map((item) => `${item.endpoint}|${item.model}`));
  const members = pruneSwarm(state.swarm.members, available);
  setState({ inventory, probing: false, runtime: { ...state.runtime, model }, swarm: { ...state.swarm, members } });
  return inventory;
}

export function setRuntime(patch: Partial<OllamaRuntimeOptions>) {
  const runtime = { ...state.runtime, ...patch };
  setState({ runtime });
  if (patch.endpoint && patch.endpoint !== state.runtime.endpoint) {
    // A new endpoint serves different models, so clear the stale pick at once.
    setState({ runtime: { ...runtime, model: '' }, error: '' });
    void refreshLocalModels();
  }
}

export function setSwarm(patch: Partial<SwarmConfig>) {
  setState({ swarm: { ...state.swarm, ...patch } });
}

export function setMemberRole(id: string, role: SwarmRole) {
  setState({
    swarm: {
      ...state.swarm,
      members: state.swarm.members.map((member) => (member.id === id ? { ...member, role } : member)),
    },
  });
}

export function toggleSwarmMember(endpoint: string, model: string) {
  const id = `${endpoint}|${model}`;
  const exists = state.swarm.members.some((member) => member.id === id);
  const members: SwarmMember[] = exists
    ? state.swarm.members.filter((member) => member.id !== id)
    : [...state.swarm.members, { id, endpoint, model, role: state.swarm.members.length === 0 ? 'planner' : 'worker' }];
  setState({ swarm: { ...state.swarm, members } });
}

/** Fill the swarm with every reachable model, one planner and the rest workers. */
export function seedSwarmFromInventory() {
  // A 0.5B model adds noise more than help, so it is not seeded by default.
  const available = reachableModels(state.inventory).filter((item) => !/0[._]5b/i.test(item.model));
  const members: SwarmMember[] = available.slice(0, 4).map((item, index) => ({
    id: `${item.endpoint}|${item.model}`,
    endpoint: item.endpoint,
    model: item.model,
    role: index === 0 ? 'planner' : index === available.length - 1 && available.length > 2 ? 'synthesizer' : 'worker',
  }));
  setState({ swarm: { ...state.swarm, enabled: true, members } });
}

export function clearLocalTrace() {
  setState({ trace: [], error: '' });
}

export function cancelLocalTask() {
  cancelRequested = true;
}

const LOCAL_TASK_SYSTEM =
  'You are Niblit, a coding assistant running on a local model. Answer the request directly. ' +
  'Use complete code where code is needed, and say what you could not check.';

/** Run one task through the single engine or the swarm and stream the answer. */
export async function runLocalTask(
  prompt: string,
  onDelta?: (delta: { content: string; thinking: string }) => void,
): Promise<TaskRunResult> {
  if (state.streaming) throw new Error('A local model task is already running. Stop it first.');
  if (!state.runtime.model) {
    throw new Error('The selected endpoint serves no model. Pick an endpoint that serves a model.');
  }
  cancelRequested = false;
  setState({ streaming: true, error: '', trace: [] });

  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: LOCAL_TASK_SYSTEM },
    { role: 'user', content: prompt },
  ];

  try {
    const result = await runTask({
      runtime: state.runtime,
      swarm: state.swarm,
      messages,
      onDelta,
      isCancelled: () => cancelRequested,
      onTrace: (entry) =>
        setState({
          trace: [...state.trace.filter((existing) => existing.id !== entry.id), entry],
        }),
    });
    setState({
      streaming: false,
      lastResult: {
        model: result.model,
        mode: result.mode,
        characters: result.text.length,
        toolCalls: result.toolCalls.length,
      },
    });
    return result;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    setState({ streaming: false, error: message });
    throw error;
  }
}
