import { desktopBinding } from '../runtimeBinding';
import { API_BASE_URL, apiUrl } from '../config/api';
import { readPreferences } from '../lib/preferences';
import type { AgentToolTrace } from './agenticChatApi';

export interface ChatResponse {
  reply: string;
  model?: string;
  assistant?: string;
  niblit_model?: {
    profile_id?: string;
    profile_schema?: string;
    base_model_id?: string;
    weights_owner?: string;
    niblit_specific_checkpoint?: boolean;
    generation_performed?: boolean;
    executed_model?: string | null;
    fallback?: boolean;
    generation_receipt?: Record<string, unknown> | null;
    // Routing transparency: present only when the backend actually supplies it.
    resolved_provider?: string | null;
    fallback_chain?: string[] | null;
    receipt_id?: string | null;
    requested_model?: string | null;
    resolved_model?: string | null;
    fallback_reason?: string | null;
  };
  memory_retrieval?: { enabled?: boolean; issues?: string[]; citations?: string[]; reason?: string };
  saved_memory?: { record_id?: string; kind?: string; label?: string; delete_hint?: string };
  memory_record_id?: string;
  error?: string;
  request_id?: string;
  tool_trace?: Array<{
    tool_call_id: string;
    tool: string;
    arguments?: Record<string, unknown>;
    status: string;
    duration_ms?: number;
    error?: string;
    note?: string;
    approval_id?: string;
    result?: unknown;
  }>;
  document_sources?: Array<{ name: string; pages_selected: number[] }>;
  artifact?: {
    artifact_id: string;
    filename: string;
    size: number;
    sha256: string;
    expires_at: number;
    download_path: string;
  };
  usage?: { input_tokens?: number; output_tokens?: number };
  estimated_cost_usd?: number | null;
}

export function responseText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of ['message', 'reply', 'text', 'content', 'summary']) {
      if (typeof record[key] === 'string') return record[key] as string;
    }
    return JSON.stringify(value);
  }
  return String(value);
}

export interface CloudChatMessage {
  role: 'user' | 'assistant' | 'system';
  content: string;
}

export interface RuntimeStatus {
  status?: string;
  runtime_mode?: string;
  active_provider?: string;
  threads?: number;
  [key: string]: unknown;
}

export const MODEL_LIST_SCHEMA = 'niblit.model-list/1' as const;

export interface ModelInfo {
  id: string;
  object?: string;
  created?: number;
  owned_by?: string;
  availability?: string;
  source?: string;
}

export interface CanonicalModelList {
  schema: typeof MODEL_LIST_SCHEMA;
  object: 'list';
  data: ModelInfo[];
  local_cloud_available?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Adapter for Core's canonical model-list contract. Invalid payloads fail visibly. */
export function parseCanonicalModelList(payload: unknown): CanonicalModelList {
  if (!isRecord(payload)) throw new Error('Core model list response is not an object.');
  if (payload.schema !== MODEL_LIST_SCHEMA) {
    throw new Error(`Unexpected model-list schema: ${String(payload.schema ?? 'missing')}`);
  }
  if (payload.object !== 'list' || !Array.isArray(payload.data)) {
    throw new Error('Core model list response has no data array.');
  }
  const data: ModelInfo[] = payload.data.map((entry) => {
    if (!isRecord(entry)) throw new Error('Core model list contains a non-object entry.');
    const id = typeof entry.id === 'string' ? entry.id.trim() : '';
    if (!id) throw new Error('Core model list contains an entry without an id.');
    const model: ModelInfo = { id };
    if (typeof entry.object === 'string') model.object = entry.object;
    if (typeof entry.created === 'number') model.created = entry.created;
    if (typeof entry.owned_by === 'string') model.owned_by = entry.owned_by;
    if (typeof entry.availability === 'string') model.availability = entry.availability;
    if (typeof entry.source === 'string') model.source = entry.source;
    return model;
  });
  return {
    schema: MODEL_LIST_SCHEMA,
    object: 'list',
    data,
    ...(typeof payload.local_cloud_available === 'boolean'
      ? { local_cloud_available: payload.local_cloud_available }
      : {}),
  };
}

export interface NativeModelProfile {
  id: 'niblit';
  display_name: string;
  kind: 'composite_cognitive_runtime';
  base_model?: {
    id?: string;
    default_id?: string;
    available_ids?: string[];
    context_limit_tokens?: number | null;
    artifact?: { file_name?: string | null; file_size_bytes?: number | null; sha256?: string | null; digest_status?: string };
    runtime_options?: Record<string, unknown> | null;
    gguf_metadata_status?: 'observed' | 'unavailable' | null;
    gguf_metadata?: {
      schema?: string;
      format?: { version?: number; file_type?: string | null; quantization_version?: number | null };
      model?: {
        architecture?: string;
        name?: string | null;
        context_length?: number | null;
        embedding_length?: number | null;
        block_count?: number | null;
        feed_forward_length?: number | null;
      };
      tokenizer?: {
        model?: string | null;
        vocabulary_entries?: number | null;
        bos_token_id?: number | null;
        eos_token_id?: number | null;
        chat_template_sha256?: string | null;
      };
      tensors?: { count?: number; stored_element_count?: number };
    } | null;
  };
  runtime_descriptor?: {
    registered?: boolean;
    loaded?: boolean;
    context_limit?: number;
    engine?: {
      backend?: string;
      runtime_version?: string;
      running?: boolean;
      context_size?: number;
      threads?: number;
      requested_gpu_layers?: number;
    } | null;
  } | null;
  artifact_identity_status?: 'observed' | 'unavailable' | 'not_requested' | 'base_model_not_registered';
  status?: { registry_status?: string; base_model_registered?: boolean; generative_ready?: boolean; reason?: string | null };
}

export async function fetchNativeModelProfile(): Promise<NativeModelProfile | null> {
  try {
    const response = await fetch(apiUrl('/api/models/native'));
    if (!response.ok) return null;
    const profile = await response.json() as NativeModelProfile;
    return profile?.id === 'niblit' ? profile : null;
  } catch {
    return null;
  }
}

export async function fetchHealth(): Promise<boolean> {
  try {
    const response = await fetch(apiUrl('/health'), { method: 'GET' });
    if (!response.ok) return false;
    const body = await response.json();
    return body.service === 'niblit';
  } catch {
    return false;
  }
}

export async function fetchRuntimeStatus(): Promise<RuntimeStatus | null> {
  try {
    const response = await fetch(apiUrl('/api/status'));
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as RuntimeStatus;
  } catch {
    return null;
  }
}

function researchSession(): string {
  let session = sessionStorage.getItem('niblitResearchSession');
  if (!session) {
    session = crypto.randomUUID() + crypto.randomUUID();
    sessionStorage.setItem('niblitResearchSession', session);
  }
  return session;
}

export interface ResearchReceipt {
  job_id: string; status: string; terminal: boolean; acknowledged?: boolean;
  phase: string; reason?: string; accepted_records?: number;
}

export async function researchReceipt(jobId: string, cancel = false): Promise<ResearchReceipt> {
  const response = await fetch(apiUrl(cancel ? '/chat/research/cancel' : `/chat/research/${encodeURIComponent(jobId)}`), {
    method: cancel ? 'POST' : 'GET',
    headers: { 'Content-Type': 'application/json', 'X-Niblit-Research-Session': researchSession() },
    ...(cancel ? { body: JSON.stringify({ job_id: jobId }) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(responseText(payload.error) || `HTTP ${response.status}`);
  return payload as ResearchReceipt;
}

export async function sendChat(text: string, signal?: AbortSignal, model?: string, attachmentIds: string[] = [], requestId?: string, workspaceId?: string): Promise<ChatResponse> {
  const response = await fetch(apiUrl('/chat'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(model === 'niblit' && requestId && /^(?:please )?research\b/i.test(text) ? { 'X-Niblit-Research-Session': researchSession() } : {}) },
    body: JSON.stringify({ text, ...(requestId ? { request_id: requestId } : {}), ...(model ? { model, use_model: true } : {}), ...(attachmentIds.length ? { attachment_ids: attachmentIds } : {}), ...(workspaceId ? { workspace_id: workspaceId } : {}) }),
    signal,
  });
  const payload = (await response.json()) as ChatResponse & { error?: string };
  if (!response.ok) {
    return { reply: '', error: responseText(payload.error) || `HTTP ${response.status}` };
  }
  return { reply: responseText(payload.reply), model:payload.model, assistant:payload.assistant, niblit_model:payload.niblit_model, memory_retrieval:payload.memory_retrieval, document_sources: payload.document_sources,
    artifact: payload.artifact, usage: payload.usage, estimated_cost_usd: payload.estimated_cost_usd,
    request_id: payload.request_id, tool_trace: payload.tool_trace,
    saved_memory: payload.saved_memory, memory_record_id: payload.memory_record_id };
}

/** Delete one saved memory record through Core's canonical memory API. */
export async function deleteMemoryRecord(recordId: string): Promise<{ deleted: boolean; already_absent?: boolean }> {
  const response = await fetch(apiUrl(`/api/memory/records/${encodeURIComponent(recordId)}`), { method: 'DELETE' });
  const payload = await response.json() as { deleted?: boolean; already_absent?: boolean; error?: unknown };
  if (!response.ok) throw new Error(responseText(payload.error) || `HTTP ${response.status}`);
  return { deleted: payload.deleted === true, already_absent: payload.already_absent };
}

/** Stream tokens from cloud-server ``POST /v1/chat/completions`` (SSE). */
export async function streamInferenceChat(
  messages: CloudChatMessage[],
  model: string,
  onToken: (token: string) => void,
  signal?: AbortSignal,
  onModel?: (meta: {
    requested_model?: string | null;
    resolved_model?: string | null;
    executed_model?: string | null;
    fallback?: boolean | null;
    fallback_reason?: string | null;
    request_id?: string | null;
  }) => void,
): Promise<void> {
  const response = await fetch(apiUrl('/v1/inference/chat'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model,
      messages,
      stream: true,
      temperature: readPreferences().temperature,
      max_tokens: readPreferences().maxTokens,
    }),
    signal,
  });

  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const payload = (await response.json()) as {
        error?: { code?: string; message?: string };
      };
      detail = payload.error?.message || payload.error?.code || detail;
    } catch {
      /* ignore */
    }
    throw new Error(detail);
  }

  const reader = response.body?.getReader();
  if (!reader) {
    throw new Error('Cloud chat stream unavailable (no response body)');
  }

  const decoder = new TextDecoder();
  let buffer = '';
  let receivedContent = false;

  while (true) {
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = done ? '' : lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) {
        continue;
      }
      const data = trimmed.slice(5).trim();
      if (data === '[DONE]') {
        if (!receivedContent) throw new Error('The model finished without returning any text.');
        return;
      }
      let parsed: {
        choices?: Array<{ delta?: { content?: string } }>;
        niblit_model?: Record<string, unknown>;
        error?: unknown;
      };
      try {
        parsed = JSON.parse(data);
      } catch {
        continue;
      }
      if (parsed.error) {
        throw new Error(responseText(parsed.error) || 'The inference server reported a streaming error.');
      }
        if (parsed.niblit_model && onModel) {
          onModel({
            requested_model: parsed.niblit_model.requested_model as string | null,
            resolved_model: parsed.niblit_model.resolved_model as string | null,
            executed_model: parsed.niblit_model.executed_model as string | null,
            fallback: parsed.niblit_model.fallback as boolean | null,
            fallback_reason: parsed.niblit_model.fallback_reason as string | null,
            request_id: parsed.niblit_model.request_id as string | null,
          });
        }
        const token = parsed.choices?.[0]?.delta?.content;
        if (token) {
          receivedContent = true;
          onToken(token);
        }
    }
    if (done) break;
  }
  if (!receivedContent) throw new Error('The inference connection closed without returning any text.');
}

/** One provider inventory from Core; availability is whatever the probe saw. */
export interface ModelProviderEntry {
  id?: string;
  available: boolean;
  reason?: string | null;
  models?: string[];
  port?: number;
  kind?: string;
  note?: string;
}

export interface ModelProviders {
  schema?: string;
  providers: Record<string, ModelProviderEntry | ModelProviderEntry[]>;
  precedence?: string[];
}

export async function fetchModelProviders(): Promise<ModelProviders | null> {
  try {
    const response = await fetch(apiUrl('/api/models/providers'));
    if (!response.ok) return null;
    const payload = (await response.json()) as ModelProviders;
    return payload && typeof payload.providers === 'object' ? payload : null;
  } catch {
    return null;
  }
}

export interface ChatStreamDone {
  streaming: boolean;
  frames?: number;
  model?: string | null;
  niblitModel?: ChatResponse['niblit_model'] | null;
  cancelled?: boolean;
  error?: boolean;
  elapsedMs?: number | null;
  toolTrace?: AgentToolTrace[];
  workCycle?: Record<string, unknown> | null;
}

export interface ChatStreamHandlers {
  onStatus?: (phase: string, detail: Record<string, unknown>) => void;
  onToken?: (delta: string, final: boolean) => void;
  onArtifact?: (artifact: NonNullable<ChatResponse['artifact']>) => void;
  onDone?: (done: ChatStreamDone) => void;
}

/**
 * Consume Core's `POST /chat/stream` SSE turn.
 *
 * `onToken` fires once per upstream delta for a provider that really streams,
 * and exactly once (with `final: true`) for a path that cannot stream. Nothing
 * here splits a finished answer into fake deltas.
 */
export async function sendChatStream(
  text: string,
  options: { model?: string; attachmentIds?: string[]; requestId?: string; useModel?: boolean; workspaceId?: string },
  handlers: ChatStreamHandlers,
  signal?: AbortSignal,
): Promise<ChatStreamDone> {
  const response = await fetch(apiUrl('/chat/stream'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      ...(options.model ? { model: options.model } : {}),
      use_model: options.useModel ?? true,
      ...(options.requestId ? { request_id: options.requestId } : {}),
      ...(options.attachmentIds?.length ? { attachment_ids: options.attachmentIds } : {}),
      ...(options.workspaceId ? { workspace_id: options.workspaceId } : {}),
    }),
    signal,
  });
  if (!response.ok) {
    let detail = `HTTP ${response.status}`;
    try {
      const payload = (await response.json()) as { error?: unknown };
      detail = responseText(payload.error) || detail;
    } catch {
      /* keep the status line */
    }
    throw new Error(detail);
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Chat stream unavailable (no response body)');

  const decoder = new TextDecoder();
  let buffer = '';
  let result: ChatStreamDone | null = null;

  const handle = (raw: string) => {
    const line = raw.trim();
    if (!line.startsWith('data:')) return false;
    const body = line.slice(5).trim();
    if (!body) return false;
    if (body === '[DONE]') return true;
    let frame: Record<string, unknown>;
    try {
      frame = JSON.parse(body) as Record<string, unknown>;
    } catch {
      return false;
    }
    const type = String(frame.type ?? '');
    if (type === 'status') {
      handlers.onStatus?.(String(frame.phase ?? 'status'), frame);
    } else if (type === 'token') {
      handlers.onToken?.(String(frame.delta ?? ''), frame.final === true);
    } else if (type === 'artifact') {
      const artifact = frame.artifact as ChatResponse['artifact'] | undefined;
      if (artifact) handlers.onArtifact?.(artifact);
    } else if (type === 'error') {
      throw new Error(responseText(frame.message) || responseText(frame.code) || 'The chat stream reported an error.');
    } else if (type === 'done') {
      result = {
        streaming: frame.streaming === true,
        frames: typeof frame.frames === 'number' ? frame.frames : undefined,
        model: (frame.model as string | null) ?? null,
        niblitModel: (frame.niblit_model as ChatResponse['niblit_model']) ?? null,
        cancelled: frame.cancelled === true,
        error: frame.error === true,
        elapsedMs: typeof frame.elapsed_ms === 'number' ? frame.elapsed_ms : null,
        toolTrace: Array.isArray(frame.tool_trace) ? (frame.tool_trace as AgentToolTrace[]) : undefined,
        workCycle: frame.work_cycle && typeof frame.work_cycle === 'object'
          ? (frame.work_cycle as Record<string, unknown>)
          : null,
      };
      handlers.onDone?.(result);
    }
    return false;
  };

  while (true) {
    const { done, value } = await reader.read();
    buffer += done ? decoder.decode() : decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = done ? '' : lines.pop() ?? '';
    for (const line of lines) {
      if (handle(line) && !result) {
        // [DONE] with no done frame: report what actually arrived.
        result = { streaming: false };
        handlers.onDone?.(result);
      }
    }
    if (done) break;
  }
  if (!result) throw new Error('The chat stream closed without a done frame.');
  return result;
}

export async function fetchCanonicalModelList(): Promise<CanonicalModelList> {
  const response = await fetch(apiUrl('/v1/inference/models'), { signal: AbortSignal.timeout(20000) });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const record = isRecord(payload) ? payload : {};
    const error = record.error;
    const message = isRecord(error) && typeof error.message === 'string'
      ? error.message
      : typeof record.detail === 'string'
        ? record.detail
        : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return parseCanonicalModelList(payload);
}

export async function fetchInferenceModels(): Promise<ModelInfo[]> {
  try {
    return (await fetchCanonicalModelList()).data;
  } catch {
    return [];
  }
}

export async function fetchCloudRuntimeStatus(): Promise<Record<string, unknown> | null> {
  try {
    const response = await fetch(apiUrl('/v1/inference/health'));
    if (!response.ok) {
      return null;
    }
    return (await response.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export function openRuntimeWebSocket(
  onFrame: (frame: Record<string, unknown>) => void,
  onError?: (message: string) => void,
): () => void {
  const wsBase = API_BASE_URL.replace(/^http/, 'ws');
  const instance = desktopBinding()?.instance;
  const url = `${wsBase}/ws/runtime${instance ? '?desktop_instance=' + encodeURIComponent(instance) : ''}`;
  let socket: WebSocket | undefined;
  let closed = false;
  let failures = 0;
  let retry: ReturnType<typeof setTimeout> | undefined;
  function connect() {
    if (closed) return;
    socket = new WebSocket(url);
    socket.onopen = () => { failures = 0; };
    socket.onmessage = (event) => {
      try { onFrame(JSON.parse(String(event.data)) as Record<string, unknown>); }
      catch { onError?.('Malformed runtime stream frame'); }
    };
    socket.onerror = () => onError?.('Runtime stream unavailable; HTTP status polling remains active');
    socket.onclose = (event) => {
      if (closed) return;
      if (event.code === 1008) { onError?.('Runtime stream identity rejected; relaunch through its owning Core'); return; }
      if (++failures > 6) { onError?.('Runtime stream retry limit reached; continuing bounded HTTP polling'); return; }
      const delay = Math.min(30000, 1000 * 2 ** (failures - 1));
      onError?.(`Runtime stream disconnected; retry ${failures}/6 in ${delay / 1000}s`);
      retry = setTimeout(connect, delay);
    };
  }
  // Defer the first dial by a tick: React StrictMode and route remounts run the
  // effect cleanup synchronously, and closing a socket that is still handshaking
  // makes the browser log "closed before the connection is established". The
  // tick lets that cleanup cancel before any socket exists.
  retry = setTimeout(connect, 0);
  return () => { closed = true; if (retry) clearTimeout(retry); socket?.close(); };
}
