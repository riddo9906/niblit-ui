import { invoke, isTauri } from '@tauri-apps/api/core';

/** The local endpoints the desktop can stream from. Ollama and llama.cpp speak
 * two different discovery and chat protocols, so each entry says which one. */
export type EndpointKind = 'ollama' | 'openai';

export interface ModelEndpoint {
  id: string;
  label: string;
  url: string;
  port: number;
  kind: EndpointKind;
}

export const MODEL_ENDPOINTS: ModelEndpoint[] = [
  { id: 'ollama-11435', label: 'Ollama 11435 · local primary', url: 'http://127.0.0.1:11435', port: 11435, kind: 'ollama' },
  { id: 'ollama-11434', label: 'Ollama 11434 · docker', url: 'http://127.0.0.1:11434', port: 11434, kind: 'ollama' },
  { id: 'llamacpp-8766', label: 'llama.cpp 8766 · coder 3B', url: 'http://127.0.0.1:8766/v1', port: 8766, kind: 'openai' },
  { id: 'llamacpp-8773', label: 'llama.cpp 8773 · worker A', url: 'http://127.0.0.1:8773/v1', port: 8773, kind: 'openai' },
  { id: 'llamacpp-8774', label: 'llama.cpp 8774 · worker B', url: 'http://127.0.0.1:8774/v1', port: 8774, kind: 'openai' },
  { id: 'llamacpp-8775', label: 'llama.cpp 8775 — tuned 0.5B', url: 'http://127.0.0.1:8775/v1', port: 8775, kind: 'openai' },
  { id: 'cloud-8791', label: 'Cloud / llama.cpp 8791', url: 'http://127.0.0.1:8791/v1', port: 8791, kind: 'openai' },
];

export interface EndpointInventory {
  id: string;
  label: string;
  url: string;
  port: number;
  kind: EndpointKind;
  reachable: boolean;
  models: string[];
  loaded: string[];
  /** Why the list is empty, in plain words. Never a guess about the models. */
  note: string;
}

export function endpointByUrl(url: string): ModelEndpoint | undefined {
  return MODEL_ENDPOINTS.find((entry) => entry.url === url);
}

function emptyEntry(endpoint: ModelEndpoint, note: string): EndpointInventory {
  return {
    id: endpoint.id,
    label: endpoint.label,
    url: endpoint.url,
    port: endpoint.port,
    kind: endpoint.kind,
    reachable: false,
    models: [],
    loaded: [],
    note,
  };
}

interface RawProbe {
  reachable: boolean;
  models: string[];
  loaded_models: string[];
  detail: string;
}

/** Ask one endpoint which models it really serves. Nothing is invented: a
 * missing endpoint reports no models and the reason why. */
/** An embedding model answers vectors, not chat, so it is never offered as a
 * chat model or a swarm worker. */
export function isChatModel(model: string): boolean {
  return model.trim().length > 0 && !/embed/i.test(model);
}

export async function probeEndpoint(endpoint: ModelEndpoint): Promise<EndpointInventory> {
  if (!isTauri()) {
    return emptyEntry(endpoint, 'Model discovery needs the Niblit desktop app.');
  }
  try {
    const probe = await invoke<RawProbe>(
      endpoint.kind === 'ollama' ? 'list_ollama_models' : 'list_openai_models',
      { port: endpoint.port },
    );
    const models = Array.from(new Set((probe.models ?? []).filter(Boolean))).sort();
    return {
      ...emptyEntry(endpoint, ''),
      reachable: probe.reachable === true,
      models,
      loaded: probe.loaded_models ?? [],
      note: !probe.reachable
        ? probe.detail || `${endpoint.url} did not return a model list.`
        : models.length === 0
          ? `Reachable, but it serves no models yet.`
          : '',
    };
  } catch (error) {
    return emptyEntry(endpoint, error instanceof Error ? error.message : String(error));
  }
}

export async function probeAllEndpoints(): Promise<EndpointInventory[]> {
  return Promise.all(MODEL_ENDPOINTS.map((endpoint) => probeEndpoint(endpoint)));
}

/** Every model the user can pick right now, each paired with the endpoint that
 * actually serves it. */
export function reachableModels(inventory: EndpointInventory[]): Array<{
  endpoint: string;
  endpointLabel: string;
  kind: EndpointKind;
  model: string;
}> {
  return inventory.flatMap((entry) =>
    entry.reachable
      ? entry.models.filter(isChatModel).map((model) => ({
          endpoint: entry.url,
          endpointLabel: entry.label,
          kind: entry.kind,
          model,
        }))
      : [],
  );
}
