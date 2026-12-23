import { FormEvent, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiUrl } from '../config/api';
import { usePreferences } from '../lib/preferences';
import {
  CloudChatMessage,
  fetchInferenceModels,
  fetchModelProviders,
  fetchNativeModelProfile,
  type ModelProviderEntry,
  type ModelProviders,
  type NativeModelProfile,
  deleteMemoryRecord,
  sendChat,
  sendChatStream,
  researchReceipt,
  responseText,
  streamInferenceChat,
} from '../services/niblitApi';
import { useRuntimeStore } from '../state/runtimeStore';
import { cn } from '../lib/utils';
import { StatusDot, statusKind } from '../components/ui/StatusDot';
import { type ChatAttachment, indexAttachment, documentContext } from '../services/attachmentsApi';
import { approveAgentTool, decideExternalApproval, fetchAgentToolCatalog, retryExternalApproval, sendAgenticChat, type AgentToolCatalog, type AgentToolTrace } from '../services/agenticChatApi';
import OllamaAgenticWorkspace from '../components/OllamaAgenticWorkspace';
import { runLocalTask, useLocalRuntime } from '../state/localRuntimeStore';
import ChatMarkdown from '../components/chat/ChatMarkdown';
import ArtifactCard, { type ArtifactRef } from '../components/chat/ArtifactCard';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  ts: string;
  /** The model id that the provider itself reported for this answer. Never guessed. */
  model?: string | null;
  streaming?: boolean;
  attachments?: ChatAttachment[];
  toolTrace?: AgentToolTrace[];
  workCycle?: Record<string, unknown> | null;
  savedMemory?: { record_id?: string; kind?: string; label?: string };
  artifact?: ArtifactRef;
}

type ChatMode = 'runtime' | 'inference';

/**
 * Core's own /chat route answers two identities: the composite cognitive
 * runtime (`niblit`) and the first-party decoder (`niblit-native[:checkpoint]`).
 * Everything else is an external GGUF/OpenAI id served by /v1/inference/chat.
 */
function isCoreRoutedModel(model: string): boolean {
  return model === 'niblit' || model.startsWith('niblit-native');
}

function safeToolArguments(value: unknown): string {
  if (value === undefined) return '';
  return JSON.stringify(value, (key, item) =>
    /token|secret|password|credential|api[_-]?key/i.test(key) ? '[REDACTED]' : item, 2,
  ) ?? String(value);
}

const STALE_REFUSAL_PATTERN =
  /^(?:i(?:'m| am) sorry,?\s*(?:but )?i (?:can't|cannot|am unable to)\b|i apologize,?\s*(?:but )?i (?:can't|cannot|am unable to)\b)/i;

function isStaleRefusalReply(message: ChatMessage): boolean {
  if (message.role !== 'assistant' || message.streaming) return false;
  if (Array.isArray(message.toolTrace) && message.toolTrace.length > 0) return false;
  const primaryLine = (message.text || '').split('\n\nRetrieved sources:')[0].trim();
  return STALE_REFUSAL_PATTERN.test(primaryLine);
}

/** The id the answering provider reported, made short enough for the header. */
function modelLabel(model: string | null | undefined): string {
  if (!model) return 'no model · this reply did not come from a model';
  const clean = model.trim().replace(/\.gguf$/i, '');
  if (clean.length <= 34) return clean;
  return `${clean.slice(0, 21)}…${clean.slice(-10)}`;
}

/** Split a reply into the answer and the source list Core appended to it. */
function splitRetrievedSources(text: string): { body: string; sources: string[] } {
  const markers = ['\n\nRetrieved evidence (not automatic factual verification):',
                   '\n\nRetrieved sources:'];
  let cut = -1;
  for (const marker of markers) {
    const index = text.indexOf(marker);
    if (index !== -1 && (cut === -1 || index < cut)) cut = index;
  }
  if (cut === -1) return { body: text, sources: [] };
  const body = text.slice(0, cut).trimEnd();
  const sources = text.slice(cut)
    .split('\n')
    .map((line) => line.replace(/^Retrieved (evidence[^:]*|sources):\s*/, '').trim())
    .filter((line) => line.length > 0 && !line.startsWith('Retrieved '));
  return { body, sources: Array.from(new Set(sources)) };
}

/** A reply body with its retrieved sources folded away until asked for. */
function AssistantBody({ text }: { text: string }) {
  const { body, sources } = splitRetrievedSources(text);
  return (
    <>
      <ChatMarkdown text={body} />
      {sources.length > 0 && (
        <details className="chat-sources">
          <summary>Sources · {sources.length}</summary>
          <ul className="chat-sources__list">
            {sources.map((source) => (
              <li key={source}><code>{source}</code></li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

/** One calm mark per model family: the first letter of the reported id. */
function modelGlyph(model: string | null | undefined): string {
  const letter = /[a-z0-9]/i.exec(model ?? '');
  return (letter?.[0] ?? '·').toUpperCase();
}

const TRANSCRIPT_KEY = 'niblit.chat.transcript.v1';

const examples = [
  'status',
  'health',
  'knowledge stats',
  'help',
];

/** Derive a truthful activity label from live runtime events only. */
function deriveActivity(
  busy: boolean,
  lastEventType?: string,
): { key: 'idle' | 'thinking' | 'memory' | 'tool' | 'active'; label: string } {
  if (busy) {
    return { key: 'thinking', label: 'Thinking…' };
  }
  const type = (lastEventType ?? '').toLowerCase();
  if (type.includes('inference') || type.includes('model')) {
    return { key: 'thinking', label: 'Inference active' };
  }
  if (type.includes('memory')) {
    return { key: 'memory', label: 'Retrieving memory' };
  }
  if (type.includes('tool') || type.includes('execution') || type.includes('command')) {
    return { key: 'tool', label: 'Executing command' };
  }
  if (type) {
    return { key: 'active', label: 'Active' };
  }
  return { key: 'idle', label: 'Idle' };
}

export default function ChatPage() {
  const preferences = usePreferences();
  const localRuntime = useLocalRuntime();
  const [searchParams] = useSearchParams();
  const { events, layerStatus } = useRuntimeStore();
  const [input, setInput] = useState('');
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [models, setModels] = useState<string[]>([]);
  const [nativeModelProfile, setNativeModelProfile] = useState<NativeModelProfile | null>(null);
  const [agentCatalog, setAgentCatalog] = useState<AgentToolCatalog | null>(null);
  const [agentCatalogError, setAgentCatalogError] = useState('');
  const [activeRequestId, setActiveRequestId] = useState<string | null>(null);
  const [selectedModel, setSelectedModel] = useState('niblit');
  const [executedModel, setExecutedModel] = useState<string | null>(null);
  const [executedMeta, setExecutedMeta] = useState<{
    requested?: string | null;
    resolved?: string | null;
    fallback?: boolean | null;
    fallbackReason?: string | null;
    requestId?: string | null;
    // Only ever set from a backend-supplied field; never inferred here.
    provider?: string | null;
    chain?: string[] | null;
  } | null>(null);
  const [providers, setProviders] = useState<ModelProviders | null>(null);
  const [streamPhase, setStreamPhase] = useState<{ phase: string; reason: string | null } | null>(null);
  const [chatMode, setChatMode] = useState<ChatMode>('inference');
  const [busy, setBusy] = useState(false);
  // A workspace mode, distinct from the model-routing `chatMode` below: Chat
  // reads as a conversation, Coding exposes the agent tools beside it.
  const [workspaceMode, setWorkspaceMode] = useState<'chat' | 'coding'>('chat');
  const [pinned, setPinned] = useState(true);
  const [error, setError] = useState('');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [activeDocuments, setActiveDocuments] = useState<ChatAttachment[]>([]);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [apiBudget, setApiBudget] = useState<{ remaining_usd: number; per_request_limit_usd: number; max_output_tokens: number } | null>(null);
  async function refreshBudget() {
    try {
      const response = await fetch(apiUrl('/api/inference/budget'));
      if (response.ok) setApiBudget(await response.json());
    } catch { setApiBudget(null); }
  }
  useEffect(() => { if (selectedModel.startsWith('openai/')) void refreshBudget(); }, [selectedModel]);
  const abortRef = useRef<AbortController | null>(null);
  const researchRef = useRef<{ jobId: string; assistantId: string } | null>(null);
  const cancellingRef = useRef(false);
  const researchCancellationRef = useRef<string | null>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  useEffect(() => { if (searchParams.get('prompt')) setInput(searchParams.get('prompt') || ''); if (searchParams.get('mode') === 'inference') setChatMode('inference'); }, [searchParams]);
  useEffect(() => {
    if (!messages.length) return;
    try {
      window.localStorage.setItem(TRANSCRIPT_KEY, JSON.stringify(
        messages.map(({ streaming, ...rest }) => rest),
      ));
    } catch { /* a full storage quota must never break chat */ }
  }, [messages]);

  // Core's stored record is the source of truth for the transcript. The copy in
  // localStorage is only a fallback, for when Core has nothing to show. An older
  // turn has no model id and must read as "no model", never a guess.
  useEffect(() => {
    const controller = new AbortController();
    const localCopy = (): ChatMessage[] => {
      try {
        const raw = window.localStorage.getItem(TRANSCRIPT_KEY);
        if (!raw) return [];
        const saved = JSON.parse(raw) as ChatMessage[];
        if (!Array.isArray(saved) || !saved.length) return [];
        return saved.map(entry => ({ ...entry, streaming: false }));
      } catch { return []; /* a saved transcript that cannot be read is ignored */ }
    };
    const apply = (restored: ChatMessage[]) => {
      setMessages(current => current.length ? current : (restored.length ? restored : localCopy()));
    };
    void fetch(apiUrl('/api/desktop/conversation'), { signal: controller.signal })
      .then(response => response.ok ? response.json() : null)
      .then(payload => {
        if (controller.signal.aborted) return;
        const restored: ChatMessage[] = (Array.isArray(payload?.messages) ? payload.messages : [])
          .filter((m: CloudChatMessage) => ['user', 'assistant'].includes(m.role))
          .map((m: CloudChatMessage & { model?: string }, index: number) => ({
            id: `restored-${index}`, role: m.role, text: responseText(m.content), ts: 'Earlier',
            model: typeof m.model === 'string' && m.model.trim() ? m.model.trim() : null,
          }));
        apply(restored);
      })
      .catch(() => { if (!controller.signal.aborted) apply([]); });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    void fetchModelProviders().then(setProviders).catch(() => setProviders(null));
    void fetchNativeModelProfile().then(setNativeModelProfile);
    void fetchInferenceModels().then((items) => {
      const ids = items.map((item) => item.id).filter(Boolean);
      setModels(ids);
      if (ids.length > 0) {
        const localModels = ids.filter(id => !id.startsWith('openai/'));
        const preferred = !preferences.defaultModel || preferences.defaultModel === 'niblit'
          ? (localModels.find(id => /qwen2\.5-coder-3b/i.test(id)) || localModels[0] || ids[0])
          : localModels.includes(preferences.defaultModel)
            ? preferences.defaultModel
            : localModels.find(id => /qwen2\.5-coder-3b/i.test(id)) || localModels[0] || ids[0];
        setSelectedModel(preferred);
        setChatMode(isCoreRoutedModel(preferred) ? 'runtime' : 'inference');
      } else {
        setSelectedModel('niblit');
        setChatMode('runtime');
      }
    });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchAgentToolCatalog(controller.signal).then(setAgentCatalog).catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setAgentCatalogError(cause instanceof Error ? cause.message : 'Capability catalogue unavailable.');
      }
    });
    return () => controller.abort();
  }, []);

  // Follow new output only while the reader is already at the bottom; scrolling
  // up to read an earlier answer is never yanked away by a streaming reply.
  useEffect(() => {
    const log = logRef.current;
    if (!log || !pinned) return;
    log.scrollTo({ top: log.scrollHeight, behavior: 'smooth' });
  }, [messages, pinned]);

  function onLogScroll() {
    const log = logRef.current;
    if (!log) return;
    const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 48;
    setPinned(atBottom);
  }

  function now(): string {
    return new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }

  function updateAssistantText(assistantId: string, text: string, streaming = false) {
    setMessages((current) =>
      current.map((message) =>
        message.id === assistantId ? { ...message, text, streaming } : message,
      ),
    );
  }

  async function approveToolCall(
    messageId: string,
    trace: AgentToolTrace,
    decision: 'approve_once' | 'deny',
  ) {
    if (!trace.approval_id) return;
    setError('');
    setMessages(current => current.map(message => message.id !== messageId ? message : {
      ...message,
      toolTrace: message.toolTrace?.map(item => item.approval_id === trace.approval_id
        ? { ...item, status: decision === 'approve_once' ? 'approving' : 'denying' }
        : item),
    }));
    try {
      if (trace.approval_mode === 'external') {
        const approvalId = trace.approval_id;
        const outcome = await decideExternalApproval(approvalId, decision);
        setMessages(current => current.map(message => message.id !== messageId ? message : {
          ...message,
          toolTrace: message.toolTrace?.map(item => item.approval_id === approvalId
            ? {
                ...item,
                status: 'retrying',
                note: 'Decision recorded; Retry Codex is running the same call with the approval ID.',
                approval_display: item.approval_mode === 'external' && item.approval_display
                  ? { ...item.approval_display, summary: 'Decision recorded; Retry Codex is running the same call with the approval ID.' }
                  : item.approval_display,
                result: undefined,
              }
            : item),
        }));
        try {
          const retry = await retryExternalApproval(approvalId);
          const header = decision === 'deny'
            ? '\n\n[Operator denied this external tool call. Retry Codex ran the same MCP call with the denial approval ID.]'
            : '\n\n[Operator approved once. Retry Codex ran the same MCP call with the approval ID.]';
          const retryText = (retry.text || '').trim();
          const retryTrace = (retry.tool_trace || []).map(item => ({
            ...item,
            note: item.note ? `${item.note} · Retry Codex` : 'Retry Codex',
          }));
          setMessages(current => current.map(message => message.id !== messageId ? message : {
            ...message,
            text: message.text + header + (retryText ? `\n\n${retryText}` : ''),
            toolTrace: [
              ...(message.toolTrace?.map(item => item.approval_id === approvalId
                ? {
                    ...item,
                    status: outcome.status,
                    note: 'Decision recorded; Retry Codex finished. See the next tool trace for its result.',
                    approval_display: item.approval_mode === 'external' && item.approval_display
                      ? { ...item.approval_display, summary: 'Decision recorded; Retry Codex finished. See the next tool trace for its result.' }
                      : item.approval_display,
                    approval_id: undefined,
                    result: undefined,
                  }
                : item) ?? []),
              ...retryTrace,
            ],
          }));
        } catch (retryCause) {
          const detail = retryCause instanceof Error ? retryCause.message : 'Retry Codex failed';
          const decisionNote = decision === 'deny'
            ? '\n\n[Operator denied this external tool call. Core recorded the denial.]'
            : '\n\n[Operator approved once. Core recorded the decision.]';
          setError(detail);
          setMessages(current => current.map(message => message.id !== messageId ? message : {
            ...message,
            text: message.text + decisionNote + `\n\n[Automatic Retry Codex failed: ${detail}]`,
            toolTrace: message.toolTrace?.map(item => item.approval_id === approvalId
              ? {
                  ...item,
                  status: outcome.status,
                  note: `Decision recorded; automatic Retry Codex failed: ${detail}`,
                  approval_display: item.approval_mode === 'external' && item.approval_display
                    ? { ...item.approval_display, summary: `Decision recorded; automatic Retry Codex failed: ${detail}` }
                    : item.approval_display,
                  approval_id: undefined,
                  result: undefined,
                }
              : item),
          }));
        }
        return;
      }
      const outcome = await approveAgentTool(trace.approval_id, decision);
      const output = safeToolArguments(outcome.result ?? outcome);
      const note = decision === 'deny'
        ? '\\n\\n[Operator denied this tool call. Nothing was executed.]'
        : '\\n\\n[Operator approved once; Core executed ' + trace.tool + '. Result follows.]\\n' + output;
      setMessages(current => current.map(message => message.id !== messageId ? message : {
        ...message,
        text: message.text + note,
        toolTrace: message.toolTrace?.map(item => item.approval_id === trace.approval_id
          ? { ...item, status: outcome.status, error: outcome.error, result: outcome.result, approval_id: undefined }
          : item),
      }));
    } catch (cause) {
      const detail = cause instanceof Error ? cause.message : 'Tool approval failed';
      setError(detail);
      setMessages(current => current.map(message => message.id !== messageId ? message : {
        ...message,
        toolTrace: message.toolTrace?.map(item => item.approval_id === trace.approval_id
          ? { ...item, status: 'error', error: detail, approval_id: undefined }
          : item),
      }));
    }
  }

  /**
   * Stream one turn through Core's SSE route.
   *
   * A provider that really yields chunks produces many `onToken` calls; the
   * governed pipeline produces exactly one (final) delta and the strip says so.
   */
  async function removeSavedMemory(messageId: string, recordId: string) {
    try {
      await deleteMemoryRecord(recordId);
      setMessages(current => current.map(message => message.id === messageId
        ? { ...message, savedMemory: undefined } : message));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Memory delete failed');
    }
  }

  async function runStreamedChat(text: string, assistantId: string, signal: AbortSignal, documents: ChatAttachment[]) {
    const requestId = crypto.randomUUID();
    let accumulated = '';
    setStreamPhase({ phase: 'accepted', reason: null });
    const done = await sendChatStream(
      text,
      { model: selectedModel || undefined, attachmentIds: documents.map(document => document.id), requestId, useModel: true,
        workspaceId: workspaceMode === 'coding' ? 'code' : 'chat' },
      {
        onStatus: (phase, detail) => setStreamPhase({ phase, reason: typeof detail.reason === 'string' ? detail.reason : null }),
        onToken: (delta, final) => {
          accumulated += delta;
          updateAssistantText(assistantId, accumulated, !final);
        },
        onArtifact: (artifact) => setMessages(current => current.map(message =>
          message.id === assistantId ? { ...message, artifact } : message)),
        onDone: (info) => {
          const model = info.niblitModel;
          // The done frame carries the id the answering provider reported.
          const answeredModel = info.model ?? model?.executed_model ?? null;
          setMessages(current => current.map(message =>
            message.id === assistantId ? { ...message, model: answeredModel } : message));
          setExecutedModel(answeredModel);
          setExecutedMeta({
            requested: selectedModel || null,
            resolved: model?.resolved_model ?? info.model ?? null,
            fallback: model?.fallback ?? null,
            fallbackReason: model?.fallback_reason ?? null,
            requestId: model?.receipt_id ?? null,
            provider: model?.resolved_provider ?? null,
            chain: Array.isArray(model?.fallback_chain) ? model?.fallback_chain ?? null : null,
          });
          setStreamPhase({ phase: info.streaming ? 'streamed' : 'complete', reason: null });
        },
      },
      signal,
    );
    // Preserve partial text on a stop; say so instead of inventing a reply.
    updateAssistantText(assistantId, accumulated || (done.cancelled ? '[stopped]' : '[no response]'), false);
    if (done.toolTrace?.length || done.workCycle) {
      setMessages(current => current.map(message => message.id === assistantId
        ? {
            ...message,
            ...(done.toolTrace?.length ? { toolTrace: done.toolTrace } : {}),
            ...(done.workCycle ? { workCycle: done.workCycle } : {}),
          }
        : message));
    }
  }

  async function runRuntimeChat(text: string, assistantId: string, signal: AbortSignal, documents: ChatAttachment[]) {
    const requestId = crypto.randomUUID();
    if (selectedModel === 'niblit' && /^(?:please )?research\b/i.test(text)) researchRef.current = { jobId: requestId, assistantId };
    const response = await sendChat(text, signal, selectedModel || undefined, documents.map(document => document.id), requestId,
      workspaceMode === 'coding' ? 'code' : 'chat');
    if (researchCancellationRef.current === assistantId) return;
    if (response.error) {
      setError(response.error);
    }
    const answeredModel = response.niblit_model?.generation_performed === false
      ? null
      : (response.model || response.niblit_model?.executed_model || null);
    setExecutedModel(answeredModel);
    setMessages(current => current.map(message =>
      message.id === assistantId ? { ...message, model: answeredModel } : message));
    const citations = response.document_sources?.map(source => `${source.name}: pages ${source.pages_selected.join(', ')}`).join('; ');
    const cost = response.estimated_cost_usd;
    const usage = cost != null ? `\n\nAPI usage: ${response.usage?.input_tokens ?? '?'} input / ${response.usage?.output_tokens ?? '?'} output tokens (including reasoning). Estimated model charge: $${cost.toFixed(4)}.` : '';
    updateAssistantText(assistantId, (response.reply || response.error || '[no response]') + (citations ? `\n\nDocument excerpts: ${citations}` : '') + usage, false);
    if (response.tool_trace?.length || response.saved_memory?.record_id) {
      setMessages(current => current.map(message => message.id === assistantId
        ? {
            ...message,
            ...(response.tool_trace?.length ? { toolTrace: response.tool_trace } : {}),
            ...(response.saved_memory?.record_id ? { savedMemory: response.saved_memory } : {}),
          }
        : message));
    }
    if (response.artifact) {
      // The artifact worker generated a real file on this desktop; show it as a
      // download card instead of a bare path.
      setMessages((current) => current.map((message) => (
        message.id === assistantId ? { ...message, artifact: response.artifact } : message
      )));
    }
  }

  async function runInferenceChat(text: string, assistantId: string, signal: AbortSignal, documents: ChatAttachment[]) {
    const history: CloudChatMessage[] = messages
      .filter((message) => (message.role === 'user' || message.role === 'assistant') && !isStaleRefusalReply(message))
      .map((message) => ({
        role: message.role as 'user' | 'assistant',
        content: message.text,
      }));
    const attachmentContext = await documentContext(documents, text, signal);
    history.push({ role: 'user', content: attachmentContext + text });

    // Paid provider adapters remain conversation-only. Local GGUF models use
    // Core's governed loop: schema validation, permission checks and dispatch
    // all remain on the Core side of the inference boundary.
    if (selectedModel.startsWith('openai/')) {
      let accumulated = '';
      await streamInferenceChat(history, selectedModel, (token) => {
        accumulated += token;
        updateAssistantText(assistantId, accumulated, true);
      }, signal, (meta) => {
        setExecutedModel(meta.executed_model ?? null);
        setMessages(current => current.map(message =>
          message.id === assistantId ? { ...message, model: meta.executed_model ?? null } : message));
        setExecutedMeta({
          requested: meta.requested_model ?? null,
          resolved: meta.resolved_model ?? null,
          fallback: meta.fallback ?? null,
          fallbackReason: meta.fallback_reason ?? null,
          requestId: meta.request_id ?? null,
        });
      });
      updateAssistantText(assistantId, accumulated || '[no response]', false);
      return;
    }

    const requestId = crypto.randomUUID();
    setActiveRequestId(requestId);
    const result = await sendAgenticChat(history, selectedModel, signal, requestId,
      workspaceMode === 'coding' ? 'code' : 'chat');
    void fetchAgentToolCatalog().then(setAgentCatalog).catch(() => undefined);
    const model = result.niblit_model;
    const answeredModel = model?.executed_model ?? null;
    setExecutedModel(answeredModel ?? selectedModel);
    setMessages(current => current.map(message =>
      message.id === assistantId ? { ...message, model: answeredModel } : message));
    setExecutedMeta({
      requested: model?.requested_model ?? selectedModel,
      resolved: model?.resolved_model ?? selectedModel,
      fallback: model?.fallback ?? false,
      fallbackReason: model?.fallback_reason ?? null,
      requestId: result.request_id ?? null,
    });
    updateAssistantText(assistantId, result.text || '[no response]', false);
    setMessages(current => current.map(message =>
      message.id === assistantId
        ? { ...message, toolTrace: result.tool_trace, streaming: false,
            ...(result.saved_memory?.record_id ? { savedMemory: result.saved_memory } : {}) }
        : message,
    ));
  }

  /** Abort an in-flight generation. Partial output is preserved and marked. */
  async function stop() {
    const research = researchRef.current;
    if (research) {
      if (cancellingRef.current) return;
      cancellingRef.current = true;
      researchCancellationRef.current = research.assistantId;
      updateAssistantText(research.assistantId, `Cancellation requested for research ${research.jobId}; waiting for backend acknowledgment…`, true);
      try {
        let receipt: Awaited<ReturnType<typeof researchReceipt>>;
        // Stop can be pressed before the admission response reaches the UI.
        for (let attempt = 0; ; attempt++) {
          try { receipt = await researchReceipt(research.jobId, true); break; }
          catch (error) {
            if (attempt >= 5 || !(error instanceof Error) || !error.message.includes('research_job_unavailable')) throw error;
            await new Promise(resolve => setTimeout(resolve, 200));
          }
        }
        const deadline = Date.now() + 45000;
        while (!receipt.terminal && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 250));
          receipt = await researchReceipt(research.jobId);
        }
        updateAssistantText(research.assistantId, `Research ${receipt.job_id}: ${receipt.status}. ${receipt.terminal ? 'Backend terminal receipt received.' : 'Backend completion remains UNKNOWN.'} Valid observations retained: ${receipt.accepted_records ?? 0}.`, false);
      } catch (error) {
        updateAssistantText(research.assistantId, `Backend research cancellation could not be confirmed: ${error instanceof Error ? error.message : 'UNKNOWN'}.`, false);
      } finally {
        abortRef.current?.abort(); abortRef.current = null;
        researchRef.current = null; cancellingRef.current = false; setBusy(false);
      }
      return;
    }
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
    setMessages((current) =>
      current.map((entry) =>
        entry.streaming
          ? { ...entry, streaming: false, text: entry.text || '[stopped]' }
          : entry,
      ),
    );
  }

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    const text = input.trim();
    if (!text || busy || attachmentBusy) {
      return;
    }
    setInput('');
    setError('');
    setStreamPhase(null);
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    const documents = attachments.length ? attachments : activeDocuments;
    if (attachments.length) setActiveDocuments(attachments);

    const userMessage: ChatMessage = {
      id: `u-${Date.now()}`,
      role: 'user',
      text,
      ts: now(),
      attachments: attachments.length > 0 ? [...attachments] : undefined,
    };
    const assistantId = `a-${Date.now()}`;
    setMessages((current) => [
      ...current,
      userMessage,
      { id: assistantId, role: 'assistant', text: '', ts: now(), streaming: true },
    ]);
    setAttachments([]);

    try {
      // Chat is the conversation surface and consumes Core's stream. Coding
      // keeps the governed agentic path (tool traces and approvals). Research
      // turns stay on /chat because their cancellation is a job receipt, not a
      // dropped connection.
      const research = selectedModel === 'niblit' && /^(?:please )?research\b/i.test(text);
      const artifactIntent = /\b(?:create|make|generate|write|build|prepare|produce|export)\b/i.test(text)
        && /\b(?:spreadsheet|workbook|xlsx|csv|document|docx|pdf|presentation|pptx|template|schedule|planner|checklist|worksheet|file)\b/i.test(text);
      if (artifactIntent) {
        // Preserve the governed tool trace and one-time approval controls in Chat.
        await runRuntimeChat(text, assistantId, controller.signal, documents);
      } else if (chatMode === 'inference' && models.length > 0 && !selectedModel.startsWith('niblit-native')) {
        await runInferenceChat(text, assistantId, controller.signal, documents);
      } else if (research) {
        await runRuntimeChat(text, assistantId, controller.signal, documents);
      } else {
        await runStreamedChat(text, assistantId, controller.signal, documents);
      }
    } catch (submitError) {
      if ((submitError as Error).name === 'AbortError') {
        if (researchCancellationRef.current !== assistantId) {
          // Keep whatever tokens already arrived; only an empty turn needs the
          // placeholder. A partial answer is marked, never discarded.
          setMessages((current) => current.map((entry) => (
            entry.id === assistantId
              ? { ...entry, streaming: false, text: entry.text ? `${entry.text}\n\n[stopped]` : '[stopped]' }
              : entry
          )));
        }
      } else {
        const message = submitError instanceof Error ? submitError.message : String(submitError);
        setError(message);
        setMessages((current) =>
          current.map((entry) =>
            entry.id === assistantId
              ? { ...entry, text: message, streaming: false, role: 'system', model: null }
              : entry,
          ),
        );
      }
    } finally {
      setActiveRequestId(null);
      if (!cancellingRef.current && abortRef.current === controller) {
        setBusy(false);
        if (abortRef.current === controller) abortRef.current = null;
        if (researchRef.current?.assistantId === assistantId) researchRef.current = null;
      }
      if (selectedModel.startsWith('openai/')) void refreshBudget();
    }
  }

  /** Send the composer text to the local engine: one model, or the swarm when it
   * is on. It lands in the same log, beside the governed Send button. */
  async function onSendStream() {
    const text = input.trim();
    if (!text || busy || localRuntime.streaming) return;
    setInput('');
    setError('');
    const assistantId = `a-local-${Date.now()}`;
    setMessages((current) => [
      ...current,
      { id: `u-local-${Date.now()}`, role: 'user', text, ts: now() },
      {
        id: assistantId,
        role: 'assistant',
        text: '',
        ts: now(),
        streaming: true,
        model: localRuntime.swarm.enabled ? 'local swarm' : localRuntime.runtime.model || null,
      },
    ]);
    let buffered = '';
    try {
      const result = await runLocalTask(text, (delta) => {
        buffered += delta.content;
        updateAssistantText(assistantId, buffered, true);
      });
      setMessages((current) =>
        current.map((entry) =>
          entry.id === assistantId
            ? {
                ...entry,
                text: result.text || buffered || '[the local model returned no text]',
                streaming: false,
                model: result.model,
              }
            : entry,
        ),
      );
    } catch (streamError) {
      const message = streamError instanceof Error ? streamError.message : String(streamError);
      setError(message);
      setMessages((current) =>
        current.map((entry) =>
          entry.id === assistantId
            ? { ...entry, streaming: false, text: entry.text || message }
            : entry,
        ),
      );
    }
  }

  async function onAttachFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    setAttachmentBusy(true); setError('');
    const loaded: ChatAttachment[] = [];
    for (const file of Array.from(files).slice(0, 4)) {
      try {
        loaded.push(await indexAttachment(file));
      } catch (error) {
        setError(error instanceof Error ? error.message : `Could not read ${file.name}`);
      }
    }
    setAttachments((current) => [...current, ...loaded].slice(0, 4));
    setAttachmentBusy(false);
    if (fileRef.current) {
      fileRef.current.value = '';
    }
  }

  function useExample(text: string) {
    setInput(text);
    inputRef.current?.focus();
  }

  const activity = deriveActivity(busy, events[0]?.type);
  const activeToolEvents = activeRequestId ? events.filter(event => {
    if (!event.type.startsWith('agent.tool.')) return false;
    const outer = event.payload as Record<string, unknown>;
    const payload = outer.payload && typeof outer.payload === 'object'
      ? outer.payload as Record<string, unknown>
      : outer;
    return payload.request_id === activeRequestId;
  }).map(event => {
    const outer = event.payload as Record<string, unknown>;
    const payload = outer.payload && typeof outer.payload === 'object'
      ? outer.payload as Record<string, unknown>
      : outer;
    return {
      id: event.id,
      type: event.type,
      tool: String(payload.tool ?? 'unknown tool'),
      status: String(payload.status ?? 'unknown'),
      duration: typeof payload.duration_ms === 'number' ? payload.duration_ms : null,
    };
  }) : [];
  const coreKind = statusKind(layerStatus.cognitive);
  const niblitLabel = (nativeModelProfile?.display_name || 'Niblit — Unified Cognitive Assistant')
    + (nativeModelProfile?.base_model?.id && nativeModelProfile.base_model.id !== 'UNKNOWN' ? ` · ${nativeModelProfile.base_model.id}` : '')
    + (nativeModelProfile?.base_model?.gguf_metadata?.model?.architecture ? ` · ${nativeModelProfile.base_model.gguf_metadata.model.architecture}` : '')
    + (nativeModelProfile?.base_model?.context_limit_tokens ? ` · ${nativeModelProfile.base_model.context_limit_tokens.toLocaleString()} runtime ctx` : '')
    + (nativeModelProfile?.base_model?.gguf_metadata?.model?.context_length ? ` / ${nativeModelProfile.base_model.gguf_metadata.model.context_length.toLocaleString()} model ctx` : '')
    + (nativeModelProfile?.artifact_identity_status === 'observed' ? ` · ${nativeModelProfile.runtime_descriptor?.loaded ? 'loaded' : 'registered'}` : '');

  // Group the model menu by the provider that reported it. Availability comes
  // from GET /api/models/providers; nothing here is hardcoded, and a provider
  // that is down is shown as unavailable with its reported reason.
  const modelGroups = (() => {
    const data = providers?.providers;
    const entriesOf = (value: ModelProviderEntry | ModelProviderEntry[] | undefined) =>
      Array.isArray(value) ? value : value ? [value] : [];
    const composite = Array.isArray(data?.niblit) ? null : (data?.niblit as ModelProviderEntry | undefined);
    const local = Array.isArray(data?.local_gguf) ? null : (data?.local_gguf as ModelProviderEntry | undefined);
    const cloud = Array.isArray(data?.cloud) ? null : (data?.cloud as ModelProviderEntry | undefined);
    const claimed = new Set<string>();
    const take = (list?: string[]) => (list || []).filter(model => {
      if (!model || claimed.has(model)) return false;
      claimed.add(model);
      return true;
    });
    const groups: Array<{ id: string; label: string; available: boolean; reason: string | null; models: string[] }> = [];
    groups.push({
      id: 'niblit',
      label: 'Niblit (Native Local LLM)',
      available: composite ? composite.available !== false : true,
      reason: composite?.reason ?? null,
      models: take(['niblit', 'niblit-native', ...models.filter(model => model.startsWith('niblit'))]),
    });
    for (const entry of entriesOf(data?.ollama)) {
      const id = entry.id || 'ollama';
      const listed = take(entry.models);
      if (!listed.length) continue;
      groups.push({
        id,
        label: id === 'ollama_b' ? 'Ollama B' : id === 'ollama_a' ? 'Ollama A' : id,
        available: entry.available === true,
        reason: entry.reason ?? null,
        models: listed,
      });
    }
    const codex = Array.isArray(data?.codex) ? null : (data?.codex as ModelProviderEntry | undefined);
    const codexModels = take([
      ...(codex?.models && Array.isArray(codex.models) ? codex.models : []),
      ...models.filter(model => model.startsWith('codex/')),
    ]);
    if (codexModels.length) {
      groups.push({
        id: 'codex',
        label: 'Codex (ChatGPT subscription · governed MCP)',
        available: codex ? codex.available !== false : true,
        reason: codex?.reason ?? null,
        models: codexModels,
      });
    }
    const localGgufModels = take([
      ...models.filter(model => !model.startsWith('niblit') && !model.startsWith('openai/') && !model.startsWith('codex/') && !model.includes(':')),
      'qwen2.5-coder-3b',
      'qwen2.5-coder-14b',
      'qwen3-8b',
      'qwen3-4b',
      'qwen3-1.7b',
      'gemma3-4b-it',
      'llama3.2-1b',
      'qwen2.5-0.5b',
    ]);
    if (localGgufModels.length) {
      groups.push({
        id: 'local_gguf',
        label: 'Local GGUF (Niblit Agentic)',
        available: local ? local.available !== false : true,
        reason: local?.reason ?? null,
        models: localGgufModels,
      });
    }
    const paid = take(models.filter(model => model.startsWith('openai/')));
    if (paid.length) groups.push({ id: 'paid', label: 'Paid API', available: true, reason: null, models: paid });
    const rest = take(models.filter(model => !claimed.has(model)));
    if (rest.length) {
      groups.push({ id: 'inventory', label: 'Core inference', available: cloud ? cloud.available !== false : true,
        reason: cloud?.reason ?? null, models: rest });
    }
    return groups.filter(group => group.models.length > 0);
  })();
  const selectionMissing = Boolean(selectedModel) && !modelGroups.some(group => group.models.includes(selectedModel));

  // Every provider the endpoint reported, including the ones with no
  // addressable models, so a down provider is visible instead of silently gone.
  const providerBadges = (() => {
    const data = providers?.providers;
    if (!data) return [];
    const entriesOf = (value: ModelProviderEntry | ModelProviderEntry[] | undefined) =>
      Array.isArray(value) ? value : value ? [value] : [];
    const one = (value: ModelProviderEntry | ModelProviderEntry[] | undefined) =>
      Array.isArray(value) ? null : (value as ModelProviderEntry | undefined);
    const badges: Array<{ id: string; label: string; available: boolean; reason: string | null }> = [];
    const composite = one(data.niblit);
    if (composite) badges.push({ id: 'niblit', label: 'Niblit', available: composite.available !== false, reason: composite.reason ?? null });
    for (const entry of entriesOf(data.ollama)) {
      const id = entry.id || 'ollama';
      badges.push({
        id,
        label: id === 'ollama_b' ? 'Ollama B' : id === 'ollama_a' ? 'Ollama A' : id,
        available: entry.available === true,
        reason: entry.reason ?? null,
      });
    }
    const local = one(data.local_gguf);
    if (local) badges.push({ id: 'local_gguf', label: 'Local GGUF', available: local.available === true, reason: local.reason ?? null });
    const cloud = one(data.cloud);
    if (cloud) badges.push({ id: 'cloud', label: 'Cloud', available: cloud.available !== false, reason: cloud.reason ?? null });
    const codex = one(data.codex);
    if (codex) badges.push({ id: 'codex', label: 'Codex', available: codex.available === true, reason: codex.reason ?? null });
    return badges;
  })();

  const codingTraceExtra = (
    <>
      <details className="chat-tool-trace chat-agent-catalog">
        <summary>
          Agent capabilities · {agentCatalog ? agentCatalog.registry_ready ? `${agentCatalog.tool_count} tools` : 'registry initializes on first agent request' : agentCatalogError ? 'unavailable' : 'loading'}
          {agentCatalog ? ` · ${agentCatalog.skills.count} skills` : ''}
        </summary>
        {agentCatalogError && <p className="chat-tool-trace__error">{agentCatalogError}</p>}
        {agentCatalog && !agentCatalog.registry_ready && (
          <p>The capability list becomes available after Core initializes the governed agent registry. A catalogue read does not start or modify Core.</p>
        )}
        {agentCatalog && agentCatalog.registry_ready && (
          <div className="chat-tool-trace__items">
            <section className="chat-tool-trace__item">
              <strong>MCP providers</strong>
              {Object.entries(agentCatalog.mcp.servers).map(([name, status]) => (
                <div key={name} className="chat-tool-trace__heading">
                  <code>{name}</code>
                  <span className={'chat-tool-trace__status chat-tool-trace__status--' + (status.available ? 'success' : 'error')}>
                    {status.available ? 'connected' : 'unavailable'}
                  </span>
                </div>
              ))}
            </section>
            <section className="chat-tool-trace__item">
              <strong>Instruction packs · {agentCatalog.skills.count}</strong>
              {agentCatalog.skills.skills.map(skill => (
                <div key={skill.name} className="chat-tool-trace__heading">
                  <code>{skill.name}</code>
                  <span className="chat-tool-trace__duration">{skill.source}</span>
                  <span>{skill.description}</span>
                </div>
              ))}
            </section>
            <section className="chat-tool-trace__item">
              <strong>Registered tools · {agentCatalog.tool_count}</strong>
              {agentCatalog.tools.map(tool => (
                <div key={tool.name} className="chat-tool-trace__item">
                  <div className="chat-tool-trace__heading">
                    <code>{tool.name}</code>
                    <span className={'chat-tool-trace__status chat-tool-trace__status--' + (tool.available ? 'success' : 'error')}>
                      {tool.available ? 'available' : 'unavailable'}
                    </span>
                    {tool.requires_authorization && <span className="chat-tool-trace__status chat-tool-trace__status--authorization_required">approval required</span>}
                  </div>
                  <span>{tool.category} · {tool.risk_class} risk · {tool.side_effect_level}</span>
                  <p>{tool.description}</p>
                </div>
              ))}
            </section>
          </div>
        )}
      </details>

      {activeToolEvents.length > 0 && (
        <details className="chat-tool-trace" open>
          <summary>Live tool execution · {activeToolEvents.length} events</summary>
          <div className="chat-tool-trace__items">
            {activeToolEvents.map(event => (
              <section className="chat-tool-trace__item" key={event.id}>
                <div className="chat-tool-trace__heading">
                  <code>{event.tool}</code>
                  <span className={'chat-tool-trace__status chat-tool-trace__status--' + event.status}>
                    {event.type.replace('agent.tool.', '')} · {event.status.replace(/_/g, ' ')}
                  </span>
                  {event.duration != null && <span className="chat-tool-trace__duration">{event.duration.toFixed(1)} ms</span>}
                </div>
              </section>
            ))}
          </div>
        </details>
      )}
    </>
  );

  const codingConversation = (
    <>
      <div className="chat-log" ref={logRef} aria-live="polite" onScroll={onLogScroll}>
        {messages.length === 0 ? (
          <div className="chat-empty-state">
            <div className="chat-empty-title">Ask Niblit, inspect the system, or run a task…</div>
            <div className="chat-empty-subtitle">
              Messages route through Core governance · Ctrl+K opens the command palette
            </div>
            <div className="chat-examples">
              {examples.map((example) => (
                <button
                  key={example}
                  type="button"
                  className="chat-example-btn"
                  onClick={() => useExample(example)}
                >
                  {example}
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((message) => (
            <article key={message.id} className={`chat-msg chat-msg--${message.role}`}>
              <header className="chat-msg__header">
                {message.role === 'assistant' && (
                  <span
                    className={cn('chat-msg__avatar', message.streaming ? 'chat-msg__avatar--streaming' : 'chat-msg__avatar--idle')}
                    aria-hidden="true"
                  >
                    {modelGlyph(message.model)}
                  </span>
                )}
                <span
                  className="chat-msg__role"
                  title={message.role === 'assistant'
                    ? message.model || 'This reply did not come from a model (status line, refusal or tool result).'
                    : undefined}
                >
                  {message.role === 'user'
                    ? 'You'
                    : message.role === 'system'
                      ? 'System'
                      : message.model
                        ? modelLabel(message.model)
                        : message.streaming ? 'waiting for the model id…' : 'no model · not a model reply'}
                </span>
                {message.attachments?.map((file) => (
                  <span key={file.name} className="chat-msg__attachment" title={file.name}>
                    ⎘ {file.name}
                  </span>
                ))}
                <span className="chat-msg__ts">{message.ts}</span>
                {message.role === 'assistant' && message.streaming && (
                  <span className="chat-streaming">
                    <span className="chat-streaming-dot" />
                    {chatMode === 'inference' && !selectedModel.startsWith('openai/') ? 'agent running…' : 'streaming…'}
                  </span>
                )}
              </header>
              <div className="chat-msg__body">
                <AssistantBody text={message.text} />
                {message.streaming ? <span className="chat-cursor">▍</span> : null}
              </div>
              {message.savedMemory?.record_id && (
                <div className="chat-saved-memory">
                  <span>● {message.savedMemory.kind === 'task_summary' ? 'Summary saved to memory' : 'Saved to memory'}</span>
                  <button
                    type="button"
                    className="chat-saved-memory__delete"
                    onClick={() => void removeSavedMemory(message.id, message.savedMemory!.record_id!)}
                  >
                    Delete from memory
                  </button>
                </div>
              )}
              {message.artifact && <ArtifactCard artifact={message.artifact} />}
              {message.workCycle && (
                <details className="chat-tool-trace">
                  <summary>
                    Work cycle · {String(message.workCycle.status ?? 'recorded')}
                    {message.workCycle.cycles_run != null
                      ? ` · ${String(message.workCycle.cycles_run)} cycle${String(message.workCycle.cycles_run) === '1' ? '' : 's'}`
                      : ''}
                  </summary>
                  <div className="chat-tool-trace__items">
                    <section className="chat-tool-trace__item">
                      <div className="chat-tool-trace__heading">
                        <code>{String(message.workCycle.task_id ?? message.workCycle.cycle_id ?? 'work task')}</code>
                        <span className="chat-tool-trace__status">
                          {String(message.workCycle.task_status ?? message.workCycle.status ?? 'recorded')}
                        </span>
                        {message.workCycle.steps_used != null && (
                          <span className="chat-tool-trace__duration">{String(message.workCycle.steps_used)} steps</span>
                        )}
                      </div>
                      {message.workCycle.stop_reason != null && (
                        <p>Stop reason: {String(message.workCycle.stop_reason)}</p>
                      )}
                      {Array.isArray(message.workCycle.cycle_ids) && message.workCycle.cycle_ids.length > 0 && (
                        <p>Cycles: {message.workCycle.cycle_ids.map(String).join(', ')}</p>
                      )}
                      {message.workCycle.next_step ? (
                        <p>Next step: {String(message.workCycle.next_step)}</p>
                      ) : null}
                    </section>
                  </div>
                </details>
              )}
              {message.toolTrace && message.toolTrace.length > 0 && (
                <details
                  className="chat-tool-trace"
                  open={message.toolTrace.some(trace =>
                    trace.status === 'authorization_required'
                    || trace.status === 'retrying'
                    || (trace.approval_mode === 'external' && (trace.note || '').includes('Retry Codex')))}
                >
                  <summary>Tool activity · {message.toolTrace.length} call{message.toolTrace.length === 1 ? '' : 's'}</summary>
                  <div className="chat-tool-trace__items">
                    {message.toolTrace.map((trace, index) => (
                      <section className="chat-tool-trace__item" key={trace.tool_call_id || trace.tool + '-' + index}>
                        <div className="chat-tool-trace__heading">
                          <code>{trace.tool}</code>
                          <span className={'chat-tool-trace__status chat-tool-trace__status--' + trace.status}>
                            {trace.status.replace(/_/g, ' ')}
                          </span>
                          {trace.duration_ms != null && <span className="chat-tool-trace__duration">{trace.duration_ms.toFixed(1)} ms</span>}
                        </div>
                        {trace.arguments && Object.keys(trace.arguments).length > 0 && (
                          <pre>{safeToolArguments(trace.arguments)}</pre>
                        )}
                        {trace.error && <p className="chat-tool-trace__error">{trace.error}</p>}
                        {trace.note && <p>{trace.note}</p>}
                        {trace.status === 'authorization_required' && trace.approval_id && (
                          <div className="chat-tool-trace__approval">
                            <span>Core requires your approval before this action can run.</span>
                            {trace.approval_mode === 'external' && (
                              <span>After you approve or deny, Retry Codex will retry this same call with the approval ID.</span>
                            )}
                            {trace.approval_display && (
                              trace.approval_mode === 'external' ? (
                                <dl className="chat-tool-trace__approval-detail">
                                  <div><dt>Tool</dt><dd><code>{trace.approval_display.tool || trace.tool}</code></dd></div>
                                  {trace.approval_display.target && <div><dt>Target</dt><dd><code>{trace.approval_display.target}</code></dd></div>}
                                  {trace.approval_display.summary && <div><dt>Action</dt><dd>{trace.approval_display.summary}</dd></div>}
                                </dl>
                              ) : (
                                <dl className="chat-tool-trace__approval-detail">
                                  <div><dt>Command</dt><dd><code>{trace.approval_display.command}</code></dd></div>
                                  <div><dt>Working folder</dt><dd><code>{trace.approval_display.cwd}</code></dd></div>
                                  <div><dt>Timeout</dt><dd>{String(trace.approval_display.timeout_seconds)} s</dd></div>
                                </dl>
                              )
                            )}
                            <button type="button" onClick={() => void approveToolCall(message.id, trace, 'approve_once')}>Approve once</button>
                            <button type="button" className="chat-tool-trace__deny" onClick={() => void approveToolCall(message.id, trace, 'deny')}>Deny</button>
                          </div>
                        )}
                        {(trace.status === 'expired' || (trace.status === 'error' && /expired/i.test(trace.error || ''))) && (
                          <div className="chat-tool-trace__approval">
                            <span>Approval expired; request a fresh one for <code>{trace.tool}</code>.</span>
                            <button type="button" onClick={() => useExample(`Please request tool approval again for ${trace.tool}`)}>
                              Request approval again
                            </button>
                          </div>
                        )}
                        {trace.result !== undefined && (
                          <pre>{safeToolArguments(trace.result)}</pre>
                        )}
                      </section>
                    ))}
                  </div>
                </details>
              )}
            </article>
          ))
        )}
      </div>

      {!pinned && (
        <button
          type="button"
          className="chat-jump"
          onClick={() => {
            setPinned(true);
            const log = logRef.current;
            if (log) log.scrollTop = log.scrollHeight;
          }}
        >
          Jump to latest ↓
        </button>
      )}

      {error ? (
        <div className="chat-error" role="alert">
          <span aria-hidden="true">×</span> {error}
        </div>
      ) : null}

      <div className="chat-composer">
        {selectedModel.startsWith('openai/') && <p>Paid API model. {apiBudget ? `Niblit budget: $${apiBudget.remaining_usd.toFixed(2)} left · max $${apiBudget.per_request_limit_usd.toFixed(2)} per request · ${apiBudget.max_output_tokens} output tokens.` : 'Budget status unavailable.'} Browser agent sessions and other apps are outside this local budget.</p>}
        {attachmentBusy && <p role="status">Reading and indexing attachment pages locally…</p>}
        {activeDocuments.length > 0 && <p>Document context: {activeDocuments.map(file => file.name).join(', ')} · relevant excerpts retrieved for each question. <button type="button" onClick={() => setActiveDocuments([])}>Clear document context</button></p>}
        {attachments.length > 0 && (
          <div className="chat-composer__attachments">
            {attachments.map((file) => (
              <button
                key={file.name}
                type="button"
                className="chat-attach-chip"
                title={`${file.pages_indexed} of ${file.page_count} pages indexed${file.truncated ? ' · partial index' : ''}. Click to remove.`}
                onClick={() => setAttachments((current) => current.filter((item) => item.name !== file.name))}
              >
                ⎘ {file.name} · {file.pages_indexed}/{file.page_count} pages{file.truncated ? ' · partial' : ''} ×
              </button>
            ))}
          </div>
        )}
        <textarea
          ref={inputRef}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={(event) => {
            if (preferences.sendOnEnter && event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              void onSubmit(event);
            }
          }}
          placeholder="Ask Niblit, inspect the system, or run a task… (Shift+Enter for newline)"
          disabled={busy}
          rows={2}
        />
        <div className="chat-composer__bar">
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".pdf,.txt,.md,.py,.js,.ts,.tsx,.jsx,.json,.csv,.rst,.html,.css,.xml,.yaml,.yml,.log"
            hidden
            onChange={(event) => void onAttachFiles(event.target.files)}
          />
          <button type="button" className="chat-tool-btn" disabled={busy || attachmentBusy} onClick={() => fileRef.current?.click()}>
            + Attach
          </button>
          <span className="chat-tool-hint">Commands ⌘ Ctrl+K</span>
          <div className="chat-composer__actions">
            {busy && (
              <button type="button" className="chat-stop-btn" onClick={stop}>
                ■ Stop
              </button>
            )}
            {workspaceMode === 'coding' && (
              <button
                type="button"
                className="chat-stream-btn"
                onClick={() => void onSendStream()}
                disabled={!input.trim() || busy || localRuntime.streaming}
                title={
                  localRuntime.swarm.enabled
                    ? 'Stream this prompt through the local model swarm'
                    : 'Stream this prompt straight from the selected local model'
                }
              >
                {localRuntime.streaming ? 'Streaming…' : 'Send stream ⚡'}
              </button>
            )}
            <button
              type="button"
              className="chat-send-btn"
              onClick={(event) => void onSubmit(event)}
              disabled={!input.trim() || busy || attachmentBusy}
            >
              Send ↑
            </button>
          </div>
        </div>
      </div>
    </>
  );

  return (
    <div className="chat-page">
      <header className="chat-header">
        <div className="chat-header__identity">
          <span className="chat-header__title">Niblit</span>
          <span className="chat-header__mode">
            {selectedModel === 'niblit'
              ? 'Niblit — Unified Cognitive Assistant · governed Core routing'
              : selectedModel.startsWith('niblit-native')
                ? `Niblit native decoder · ${selectedModel.replace('niblit-native:', '') || 'best measured checkpoint'}`
                : chatMode === 'inference'
              ? `Inference · Selected ${selectedModel || 'no model'}`
              : `Core commands + conversation${selectedModel ? ` · ${selectedModel}` : ' · model unavailable'}`}
          </span>
          {executedModel && (
            <span className="chat-header__mode chat-header__mode--meta">
                {!executedMeta?.fallback || selectedModel === 'niblit'
                ? `Executed ${executedModel}`
                : `Executed ${executedModel || '?'} (fallback${executedMeta?.fallbackReason ? `: ${executedMeta.fallbackReason}` : ''})`}
              {executedMeta?.provider ? ` · via ${executedMeta.provider}` : ''}
              {executedMeta?.chain?.length ? ` · fallback chain ${executedMeta.chain.join(' → ')}` : ''}
              {executedMeta?.requestId ? ` · receipt ${executedMeta.requestId.slice(0, 8)}` : ''}
            </span>
          )}
        </div>
        <div className="chat-header__controls">
          <div className="chat-mode-switch" role="group" aria-label="Workspace mode">
            <button type="button" className={cn('chat-mode-btn', workspaceMode === 'chat' && 'chat-mode-btn--active')} onClick={() => setWorkspaceMode('chat')}>Chat</button>
            <button type="button" className={cn('chat-mode-btn', workspaceMode === 'coding' && 'chat-mode-btn--active')} onClick={() => setWorkspaceMode('coding')}>Coding</button>
          </div>
          <select className="chat-header__select" aria-label="Conversation mode" value={chatMode}
            disabled={busy} onChange={event => setChatMode(event.target.value as ChatMode)}>
            <option value="runtime">Niblit assistant</option>
            <option value="inference" disabled={!models.length}>Agentic GGUF chat</option>
          </select>
          {(models.length > 0 || chatMode === 'runtime') && (
            <select
              className="chat-header__select"
              value={selectedModel}
              onChange={(event) => {
                const nextModel = event.target.value;
                setSelectedModel(nextModel);
                // `niblit` (composite runtime) and `niblit-native*` (the
                // first-party decoder) are served by Core's /chat; only
                // GGUF/OpenAI ids go through the streaming inference endpoint.
                setChatMode(isCoreRoutedModel(nextModel) ? 'runtime' : 'inference');
              }}
              aria-label="Inference model"
            >
              {selectionMissing && <option value={selectedModel}>{selectedModel}</option>}
              {modelGroups.map((group) => (
                <optgroup
                  key={group.id}
                  label={`${group.label}${group.available ? '' : ` — unavailable${group.reason ? ` (${group.reason})` : ''}`}`}
                >
                  {group.models.map((model) => (
                    <option key={model} value={model}>
                      {model === 'niblit'
                        ? niblitLabel
                        : model === 'niblit-native'
                          ? 'niblit-native (First-Party Local Decoder)'
                          : model}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
          )}
          {providerBadges.length > 0 && (
            <div className="chat-provider-badges" aria-label="Inference provider availability">
              {providerBadges.map((badge) => (
                <span
                  key={badge.id}
                  className={cn('chat-provider-badge', badge.available ? 'is-available' : 'is-unavailable')}
                  title={`${badge.label}: ${badge.available ? 'available' : badge.reason || 'unavailable'}`}
                >
                  {badge.label}
                </span>
              ))}
            </div>
          )}
          <StatusDot kind={coreKind} label={layerStatus.cognitive} />
          <button type="button" className="chat-tool-btn" disabled={busy || !messages.length}
            title="Clear this view; stored conversation and knowledge remain available."
            onClick={() => {
              setMessages([]); setError('');
              try { window.localStorage.removeItem(TRANSCRIPT_KEY); } catch { /* ignore */ }
            }}>Clear view</button>
        </div>
      </header>

      <div className="runtime-strip" aria-live="polite">
        <span className={cn('runtime-dot', activity.key === 'idle' && 'runtime-dot--idle')} />
        <span>{busy && streamPhase
          ? (streamPhase.phase === 'accepted' ? 'Accepted by Core…'
            : streamPhase.phase === 'streaming' ? 'Streaming from the model…'
            : streamPhase.phase === 'stream_unavailable' ? 'Provider cannot stream · buffering the answer…'
            : streamPhase.phase === 'governed' ? (streamPhase.reason === 'governed_pipeline_does_not_stream' ? 'Governed pipeline · one final answer frame…' : 'Waiting for the model answer…')
            : streamPhase.phase === 'artifact' ? 'Rendering your document…'
            : streamPhase.phase === 'cancelled' ? 'Cancelled'
            : 'Finishing…')
          : busy && chatMode === 'inference' && !selectedModel.startsWith('openai/') ? 'Agent running · Core-governed tools…' : busy && selectedModel === 'niblit' ? 'Waiting for governed inference or generating…' : activity.label}</span>
        {activity.key !== 'idle' && <span className="runtime-strip__pulse" aria-hidden="true" />}
      </div>

      {workspaceMode === 'coding' ? (
        <OllamaAgenticWorkspace
          conversation={<div className="chat-main">{codingConversation}</div>}
          traceExtra={<>{codingTraceExtra}</>}
        />
      ) : (
        <div className="chat-body">
          <div className="chat-main">{codingConversation}</div>
        </div>
      )}
    </div>
  );
}

