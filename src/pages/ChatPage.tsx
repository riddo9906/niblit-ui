import { FormEvent, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiUrl } from '../config/api';
import { usePreferences } from '../lib/preferences';
import {
  CloudChatMessage,
  fetchInferenceModels,
  fetchNativeModelProfile,
  type NativeModelProfile,
  sendChat,
  researchReceipt,
  responseText,
  streamInferenceChat,
} from '../services/niblitApi';
import { useRuntimeStore } from '../state/runtimeStore';
import { cn } from '../lib/utils';
import { StatusDot, statusKind } from '../components/ui/StatusDot';
import { type ChatAttachment, indexAttachment, documentContext } from '../services/attachmentsApi';
import { approveAgentTool, fetchAgentToolCatalog, sendAgenticChat, type AgentToolCatalog, type AgentToolTrace } from '../services/agenticChatApi';
import DeskPetAvatar from '../components/DeskPetAvatar';
import OllamaAgenticWorkspace from '../components/OllamaAgenticWorkspace';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  ts: string;
  streaming?: boolean;
  attachments?: ChatAttachment[];
  toolTrace?: AgentToolTrace[];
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
  } | null>(null);
  const [chatMode, setChatMode] = useState<ChatMode>('runtime');
  const [busy, setBusy] = useState(false);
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
    const controller = new AbortController();
    void fetch(apiUrl('/api/desktop/conversation'), { signal: controller.signal }).then(response => response.ok ? response.json() : null).then(payload => {
      if (!controller.signal.aborted && Array.isArray(payload?.messages)) {
        const restored: ChatMessage[] = payload.messages.filter((m: CloudChatMessage) => ['user', 'assistant'].includes(m.role)).map((m: CloudChatMessage, index: number) => ({ id: `restored-${index}`, role: m.role, text: responseText(m.content), ts: 'Earlier' }));
        setMessages(current => current.length ? current : restored);
      }
    }).catch(() => undefined);
    return () => controller.abort();
  }, []);

  useEffect(() => {
    void fetchNativeModelProfile().then(setNativeModelProfile);
    void fetchInferenceModels().then((items) => {
      const ids = items.map((item) => item.id).filter(Boolean);
      setModels(ids);
      if (ids.length > 0) {
        const localModels = ids.filter(id => !id.startsWith('openai/'));
        const preferred = !preferences.defaultModel || preferences.defaultModel === 'niblit'
          ? 'niblit'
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

  useEffect(() => {
    logRef.current?.scrollTo({ top: logRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages]);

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

  async function runRuntimeChat(text: string, assistantId: string, signal: AbortSignal, documents: ChatAttachment[]) {
    const requestId = crypto.randomUUID();
    if (selectedModel === 'niblit' && /^(?:please )?research\b/i.test(text)) researchRef.current = { jobId: requestId, assistantId };
    const response = await sendChat(text, signal, selectedModel || undefined, documents.map(document => document.id), requestId);
    if (researchCancellationRef.current === assistantId) return;
    if (response.error) {
      setError(response.error);
    }
    setExecutedModel(response.niblit_model?.generation_performed === false ? null : response.model || null);
    const citations = response.document_sources?.map(source => `${source.name}: pages ${source.pages_selected.join(', ')}`).join('; ');
    const cost = response.estimated_cost_usd;
    const usage = cost != null ? `\n\nAPI usage: ${response.usage?.input_tokens ?? '?'} input / ${response.usage?.output_tokens ?? '?'} output tokens (including reasoning). Estimated model charge: $${cost.toFixed(4)}.` : '';
    const diagnostics=response.assistant==='niblit' ? `\n\n[Niblit · ${response.niblit_model?.generation_performed === false ? 'Core evidence — no model generation' : response.model || 'model unavailable'} · memory ${response.memory_retrieval?.reason === 'not_needed_for_greeting' ? 'not needed for greeting' : response.memory_retrieval?.reason === 'current_runtime_evidence' ? 'not needed for runtime evidence' : response.memory_retrieval?.issues?.length ? 'degraded' : response.memory_retrieval?.enabled ? 'retrieval available' : 'unavailable'} · Core governed]` : '';
    updateAssistantText(assistantId, (response.reply || response.error || '[no response]') + (citations ? `\n\nDocument excerpts: ${citations}` : '') + usage + diagnostics, false);
  }

  async function runInferenceChat(text: string, assistantId: string, signal: AbortSignal, documents: ChatAttachment[]) {
    const history: CloudChatMessage[] = messages
      .filter((message) => message.role === 'user' || message.role === 'assistant')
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
    const result = await sendAgenticChat(history, selectedModel, signal, requestId);
    void fetchAgentToolCatalog().then(setAgentCatalog).catch(() => undefined);
    const model = result.niblit_model;
    setExecutedModel(model?.executed_model ?? selectedModel);
    setExecutedMeta({
      requested: model?.requested_model ?? selectedModel,
      resolved: model?.resolved_model ?? selectedModel,
      fallback: model?.fallback ?? false,
      fallbackReason: model?.fallback_reason ?? null,
      requestId: result.request_id ?? null,
    });
    const citations = result.memory_retrieval?.citations?.length
      ? '\n\nRetrieved sources:\n' + result.memory_retrieval.citations.map(item => '- ' + item).join('\n')
      : '';
    updateAssistantText(assistantId, (result.text || '[no response]') + citations, false);
    setMessages(current => current.map(message =>
      message.id === assistantId
        ? { ...message, toolTrace: result.tool_trace, streaming: false }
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
      if (!isCoreRoutedModel(selectedModel) && chatMode === 'inference' && models.length > 0) {
        await runInferenceChat(text, assistantId, controller.signal, documents);
      } else {
        await runRuntimeChat(text, assistantId, controller.signal, documents);
      }
    } catch (submitError) {
      if ((submitError as Error).name === 'AbortError') {
        if (researchCancellationRef.current !== assistantId) updateAssistantText(assistantId, '[stopped]', false);
      } else {
        const message = submitError instanceof Error ? submitError.message : String(submitError);
        setError(message);
        setMessages((current) =>
          current.map((entry) =>
            entry.id === assistantId
              ? { ...entry, text: message, streaming: false, role: 'system' }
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
  const pendingApprovals = messages.reduce(
    (count, message) => count + (message.toolTrace?.filter(
      trace => trace.status === 'authorization_required' && Boolean(trace.approval_id),
    ).length ?? 0),
    0,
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
            </span>
          )}
        </div>
        <div className="chat-header__controls">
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
              <option value="niblit">{nativeModelProfile?.display_name || 'Niblit — Unified Cognitive Assistant'}{nativeModelProfile?.base_model?.id && nativeModelProfile.base_model.id !== 'UNKNOWN' ? ` · ${nativeModelProfile.base_model.id}` : ''}{nativeModelProfile?.base_model?.gguf_metadata?.model?.architecture ? ` · ${nativeModelProfile.base_model.gguf_metadata.model.architecture}` : ''}{nativeModelProfile?.base_model?.context_limit_tokens ? ` · ${nativeModelProfile.base_model.context_limit_tokens.toLocaleString()} runtime ctx` : ''}{nativeModelProfile?.base_model?.gguf_metadata?.model?.context_length ? ` / ${nativeModelProfile.base_model.gguf_metadata.model.context_length.toLocaleString()} model ctx` : ''}{nativeModelProfile?.artifact_identity_status === 'observed' ? ` · ${nativeModelProfile.runtime_descriptor?.loaded ? 'loaded' : 'registered'}` : ''}</option>
              {models.map((model) => (
                <option key={model} value={model}>{model}</option>
              ))}
            </select>
          )}
          <StatusDot kind={coreKind} label={layerStatus.cognitive} />
          <button type="button" className="chat-tool-btn" disabled={busy || !messages.length}
            title="Clear this view; stored conversation and knowledge remain available."
            onClick={() => { setMessages([]); setError(''); }}>Clear view</button>
        </div>
      </header>

      <div className="runtime-strip" aria-live="polite">
        <span className={cn('runtime-dot', activity.key === 'idle' && 'runtime-dot--idle')} />
        <span>{busy && chatMode === 'inference' && !selectedModel.startsWith('openai/') ? 'Agent running · Core-governed tools…' : busy && selectedModel === 'niblit' ? 'Waiting for governed inference or generating…' : activity.label}</span>
        {activity.key !== 'idle' && <span className="runtime-strip__pulse" aria-hidden="true" />}
      </div>
      <DeskPetAvatar
        busy={busy}
        pendingApprovals={pendingApprovals}
        activeToolName={activeToolEvents[0]?.tool}
        modelName={selectedModel}
      />

      <OllamaAgenticWorkspace />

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

      <div className="chat-log" ref={logRef} aria-live="polite">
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
                <span className="chat-msg__role">
                  {message.role === 'user' ? 'You' : message.role === 'system' ? 'System' : 'Niblit'}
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
                {message.text.split('**').map((part, i) =>
                  i % 2 === 1 ? (
                    <strong key={i} className="chat-strong">{part}</strong>
                  ) : (
                    <span key={i}>{part}</span>
                  ),
                )}
                {message.streaming ? <span className="chat-cursor">▍</span> : null}
              </div>
              {message.toolTrace && message.toolTrace.length > 0 && (
                <details className="chat-tool-trace">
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
                            <button type="button" onClick={() => void approveToolCall(message.id, trace, 'approve_once')}>Approve once</button>
                            <button type="button" className="chat-tool-trace__deny" onClick={() => void approveToolCall(message.id, trace, 'deny')}>Deny</button>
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
    </div>
  );
}

