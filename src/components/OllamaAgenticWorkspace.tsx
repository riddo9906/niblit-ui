import { useCallback, useEffect, useMemo, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { desktopBinding } from '../runtimeBinding';
import {
  advanceTaskPhase as stepTaskPhase,
  appendToolResultMessage,
  resolveActiveMemorySet,
  stepStreamAccumulator,
  type AgentTaskNode,
  type AgentToolCallSpec,
  type ChatMessage,
  type MemoryCandidate,
  type MemoryHydrationItem,
  type OllamaRuntimeOptions,
  type SkillPackSummary,
  type StreamAccumulatorState,
  type TaskPhase,
} from '../services/ollamaAgentLoop';
import {
  hydrateNiblitMemoryAndSkills,
  listOllamaEndpointModels,
  proposeGovernedTask,
  recordTaskMemoryOutcome,
  streamOllamaChat,
  verifyGovernedTask,
  type OllamaEndpointProbe,
  type OllamaStreamFrame,
} from '../services/ollamaAgenticWorkspaceApi';
import { approveAgentTool, sendAgenticChat, type AgentToolTrace } from '../services/agenticChatApi';

const ENDPOINTS = [
  { label: 'Ollama 11435 (Local Primary)', url: 'http://127.0.0.1:11435', port: 11435 as const },
  { label: 'Ollama 11434 (Loopback A)', url: 'http://127.0.0.1:11434', port: 11434 as const },
  { label: 'Cloud / llama.cpp 8791/v1', url: 'http://127.0.0.1:8791/v1', port: null },
];

const WORKSPACE_ROOTS = [
  'D:\\NiblitAIOS\\repositories\\niblit-ui',
  'D:\\NiblitAIOS\\repositories\\Niblit',
  'D:\\NiblitAIOS\\repositories\\niblit-cloud-server',
  'D:\\NiblitAIOS\\integrations\\freebuff',
  'D:\\BountyForge\\bountyforge-0.2.0-windows',
];

const TASK_PHASES: TaskPhase[] = ['plan', 'inspect', 'propose_edit', 'verify', 'record_memory'];
const MAX_TOOL_LOOP_STEPS = 4;

interface AgentTurnMessage {
  id: string;
  role: 'user' | 'assistant' | 'tool';
  toolName?: string;
  thinking: string;
  content: string;
  toolCalls: AgentToolCallSpec[];
  toolTrace?: AgentToolTrace[];
}

function redactArguments(args: Record<string, unknown> | undefined): Record<string, unknown> | undefined {
  if (!args) return undefined;
  return JSON.parse(
    JSON.stringify(args, (key, value) =>
      /token|secret|password|credential|api[_-]?key|dsn/i.test(key) ? '[REDACTED]' : value,
    ),
  ) as Record<string, unknown>;
}

export function normalizeStreamToolCalls(
  rawToolCalls: OllamaStreamFrame['toolCalls'],
  sessionId: string,
): AgentToolCallSpec[] {
  if (!Array.isArray(rawToolCalls) || rawToolCalls.length === 0) return [];
  return rawToolCalls.map((raw, idx) => {
    const fnName = raw.function?.name || raw.name || `tool_${idx}`;
    const rawArgs = raw.function?.arguments ?? raw.arguments ?? {};
    let parsedArgs: Record<string, unknown> = {};
    if (typeof rawArgs === 'string') {
      try {
        const parsed = JSON.parse(rawArgs) as unknown;
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          parsedArgs = parsed as Record<string, unknown>;
        }
      } catch {
        parsedArgs = { raw_arguments: rawArgs };
      }
    } else if (rawArgs && typeof rawArgs === 'object' && !Array.isArray(rawArgs)) {
      parsedArgs = rawArgs;
    }
    return {
      id: raw.id || `${sessionId}-call-${idx}`,
      name: fnName,
      arguments: redactArguments(parsedArgs) ?? {},
    };
  });
}

export function buildConversationHistory(
  existingTurns: AgentTurnMessage[],
  pinnedContextPrefix: string,
  nextUserPrompt?: string,
): ChatMessage[] {
  const history: ChatMessage[] = [];
  if (pinnedContextPrefix) {
    history.push({ role: 'system', content: pinnedContextPrefix });
  }
  for (const t of existingTurns) {
    if (t.role === 'tool') {
      history.push({
        role: 'tool',
        tool_name: t.toolName || 'governed_tool',
        content: t.content,
      });
    } else {
      const msg: ChatMessage = {
        role: t.role,
        content: t.content,
      };
      if (t.role === 'assistant' && t.thinking) {
        msg.thinking = t.thinking;
      }
      if (t.role === 'assistant' && t.toolCalls.length > 0) {
        msg.tool_calls = t.toolCalls.map((tc) => ({
          id: tc.id,
          function: { name: tc.name, arguments: redactArguments(tc.arguments) ?? {} },
        }));
      }
      history.push(msg);
    }
  }
  if (nextUserPrompt) {
    history.push({ role: 'user', content: nextUserPrompt });
  }
  return history;
}

export default function OllamaAgenticWorkspace() {
  const [runtimeOpts, setRuntimeOpts] = useState<OllamaRuntimeOptions>({
    endpoint: 'http://127.0.0.1:11435',
    model: 'qwen3:8b',
    keepAlive: '5m',
    numCtx: 8192,
    temperature: 0.2,
    formatMode: 'text',
    jsonSchemaText: '{\n  "type": "object",\n  "properties": { "summary": { "type": "string" } }\n}',
  });
  const [availableModels, setAvailableModels] = useState<string[]>([
    'qwen3:8b',
    'nomic-embed-text:latest',
  ]);
  const [loadedModels, setLoadedModels] = useState<string[]>([]);
  const [endpointReachable, setEndpointReachable] = useState<boolean>(false);

  const [promptText, setPromptText] = useState('');
  const [turns, setTurns] = useState<AgentTurnMessage[]>([]);
  const [accumulator, setAccumulator] = useState<StreamAccumulatorState>({
    thinking: '',
    content: '',
    toolCalls: [],
  });
  const [streaming, setStreaming] = useState(false);
  const [statusBanner, setStatusBanner] = useState('');
  const [errorBanner, setErrorBanner] = useState('');

  const [tasks, setTasks] = useState<AgentTaskNode[]>([
    {
      id: 'task-init-1',
      title: 'Hydrate workspace memory & verify Tauri channel contract',
      phase: 'inspect',
      workspaceRoot: 'D:\\NiblitAIOS\\repositories\\niblit-ui',
      argsSha256: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      status: 'completed',
    },
  ]);
  const [taskTitle, setTaskTitle] = useState('Add governed diff check & memory pin');
  const [taskPhase, setTaskPhase] = useState<TaskPhase>('propose_edit');
  const [workspaceRoot, setWorkspaceRoot] = useState(WORKSPACE_ROOTS[0]);
  const [targetFile, setTargetFile] = useState('src/services/ollamaAgentLoop.ts');
  const [beforeSnippet, setBeforeSnippet] = useState('export const mode = "draft";');
  const [afterSnippet, setAfterSnippet] = useState('export const mode = "governed";');
  const [activeDiff, setActiveDiff] = useState<string>('');

  const [memoryQuery, setMemoryQuery] = useState('niblit governed mcp memory');
  const [memories, setMemories] = useState<MemoryHydrationItem[]>([]);
  const [memoryCandidates, setMemoryCandidates] = useState<MemoryCandidate[]>([]);
  const [skills, setSkills] = useState<SkillPackSummary[]>([]);
  const [hydrationNote, setHydrationNote] = useState('');

  const binding = desktopBinding();

  const refreshModels = useCallback(async (endpointUrl: string) => {
    const entry = ENDPOINTS.find((e) => e.url === endpointUrl);
    if (!entry || !entry.port) {
      setAvailableModels(['qwen3:8b', 'nomic-embed-text:latest']);
      setLoadedModels([]);
      setEndpointReachable(false);
      return;
    }
    const probe: OllamaEndpointProbe | null = await listOllamaEndpointModels(entry.port);
    if (probe) {
      setEndpointReachable(probe.reachable);
      const merged = Array.from(new Set(['qwen3:8b', 'nomic-embed-text:latest', ...probe.models]));
      setAvailableModels(merged);
      setLoadedModels(probe.loaded_models);
      if (probe.models.length > 0 && !merged.includes(runtimeOpts.model)) {
        setRuntimeOpts((prev) => ({ ...prev, model: probe.models[0] }));
      }
    }
  }, [runtimeOpts.model]);

  const hydrateContext = useCallback(async (queryStr: string) => {
    const result = await hydrateNiblitMemoryAndSkills(queryStr);
    setMemories(result.memories);
    setSkills(result.skills);
    setHydrationNote(result.sourceNote);
  }, []);

  useEffect(() => {
    void refreshModels(runtimeOpts.endpoint);
  }, [runtimeOpts.endpoint, refreshModels]);

  useEffect(() => {
    void hydrateContext(memoryQuery);
  }, [hydrateContext]);

  const pinnedContextPrefix = useMemo(() => {
    const pinnedItems = memories
      .filter((m) => m.pinned)
      .map((m) => `[${m.disposition.toUpperCase()} ${m.memoryType}] ${m.content}`);
    const resolvedCandidates = memoryCandidates.map(
      (c) => `[${c.disposition.toUpperCase()} CANDIDATE ${c.key}] ${c.summary}`,
    );
    const skillNames = skills.slice(0, 4).map((s) => s.name).join(', ');
    if (!pinnedItems.length && !resolvedCandidates.length && !skillNames) return '';
    return [
      'Hydrated Niblit Context (read-only guidance; no niblit.approve; paper trading only; exclude 622748453):',
      ...pinnedItems,
      ...resolvedCandidates,
      skillNames ? `Active Skills: ${skillNames}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  }, [memories, memoryCandidates, skills]);

  const executeGovernedToolCalls = async (
    toolCalls: AgentToolCallSpec[],
    workingMessages: ChatMessage[],
    turnId: string,
  ): Promise<{ updatedMessages: ChatMessage[]; awaitApproval: boolean; traces: AgentToolTrace[] }> => {
    let nextMessages = [...workingMessages];
    let awaitApproval = false;
    const traces: AgentToolTrace[] = [];

    for (const tc of toolCalls) {
      const started = performance.now();
      const safeArgs = redactArguments(tc.arguments) ?? {};
      if (tc.name === 'hydrate_memory_skills') {
        const q = typeof tc.arguments.query === 'string' ? tc.arguments.query : memoryQuery;
        const hydrated = await hydrateNiblitMemoryAndSkills(q);
        setMemories(hydrated.memories);
        setSkills(hydrated.skills);
        const payload = { source: hydrated.sourceNote, memory_count: hydrated.memories.length, skills: hydrated.skills.map((s) => s.name) };
        nextMessages = appendToolResultMessage(nextMessages, tc.name, payload);
        traces.push({
          tool_call_id: tc.id,
          tool: tc.name,
          arguments: safeArgs,
          status: 'completed',
          duration_ms: performance.now() - started,
          result: payload,
        });
        setTurns((prev) => [
          ...prev,
          {
            id: `turn-tool-${turnId}-${tc.id}-${Date.now()}`,
            role: 'tool',
            toolName: tc.name,
            thinking: '',
            content: JSON.stringify(payload),
            toolCalls: [],
          },
        ]);
      } else {
        const pendingTrace: AgentToolTrace = {
          tool_call_id: tc.id,
          tool: tc.name,
          arguments: safeArgs,
          status: 'authorization_required',
          duration_ms: performance.now() - started,
          approval_id: `appr-${tc.id}-${Date.now()}`,
        };
        traces.push(pendingTrace);
        awaitApproval = true;
      }
    }

    return { updatedMessages: nextMessages, awaitApproval, traces };
  };

  const handleSendPrompt = async () => {
    const trimmed = promptText.trim();
    if (!trimmed || streaming) return;
    setErrorBanner('');
    setStatusBanner('');
    setStreaming(true);
    setPromptText('');

    const userTurnId = `turn-u-${Date.now()}`;
    const nextUserTurn: AgentTurnMessage = {
      id: userTurnId,
      role: 'user',
      thinking: '',
      content: trimmed,
      toolCalls: [],
    };
    setTurns((prev) => [...prev, nextUserTurn]);

    let conversation = buildConversationHistory(turns, pinnedContextPrefix, trimmed);

    try {
      for (let step = 0; step < MAX_TOOL_LOOP_STEPS; step += 1) {
        const assistantTurnId = `turn-a-${Date.now()}-${step}`;
        let runningAcc: StreamAccumulatorState = { thinking: '', content: '', toolCalls: [] };
        setAccumulator(runningAcc);

        if (isTauri() && runtimeOpts.endpoint.includes(':1143')) {
          await streamOllamaChat(
            runtimeOpts,
            conversation as unknown as Array<Record<string, unknown>>,
            assistantTurnId,
            (frame) => {
              if (frame.error) {
                setErrorBanner(frame.error);
              }
              const parsedCalls = normalizeStreamToolCalls(frame.toolCalls, assistantTurnId);
              if (parsedCalls.length > 0) {
                for (const call of parsedCalls) {
                  runningAcc = stepStreamAccumulator(runningAcc, {
                    thinkingDelta: frame.thinkingDelta,
                    contentDelta: frame.contentDelta,
                    toolCall: call,
                  });
                }
              } else {
                runningAcc = stepStreamAccumulator(runningAcc, {
                  thinkingDelta: frame.thinkingDelta,
                  contentDelta: frame.contentDelta,
                });
              }
              setAccumulator(runningAcc);
            },
          );
          const completedAssistant: AgentTurnMessage = {
            id: assistantTurnId,
            role: 'assistant',
            thinking: runningAcc.thinking,
            content: runningAcc.content || '[stream finished without text content]',
            toolCalls: runningAcc.toolCalls,
            ...(runningAcc.toolCalls.length > 0
              ? {
                  toolTrace: runningAcc.toolCalls.map((call) => ({
                    tool_call_id: call.id,
                    tool: call.name,
                    arguments: call.arguments,
                    status: call.name === 'hydrate_memory_skills' ? 'completed' : 'authorization_required',
                    ...(call.name === 'hydrate_memory_skills'
                      ? {}
                      : { approval_id: `appr-${call.id}-${Date.now()}` }),
                  })),
                }
              : {}),
          };
          setTurns((prev) => [...prev, completedAssistant]);
          conversation.push({
            role: 'assistant',
            content: completedAssistant.content,
            ...(completedAssistant.thinking ? { thinking: completedAssistant.thinking } : {}),
            ...(completedAssistant.toolCalls.length
              ? {
                  tool_calls: completedAssistant.toolCalls.map((item) => ({
                    id: item.id,
                    function: { name: item.name, arguments: redactArguments(item.arguments) ?? {} },
                  })),
                }
              : {}),
          });

          if (completedAssistant.toolCalls.length === 0) {
            break;
          }
          const stepOutcome = await executeGovernedToolCalls(
            completedAssistant.toolCalls,
            conversation,
            assistantTurnId,
          );
          conversation = stepOutcome.updatedMessages;
          if (stepOutcome.awaitApproval) {
            setStatusBanner('Tool execution paused at awaiting_approval; use approve_once or deny.');
            break;
          }
          void refreshModels(runtimeOpts.endpoint);
        } else {
          const res = await sendAgenticChat(
            conversation.map((m) => ({
              role: (m.role === 'assistant' || m.role === 'system' ? m.role : 'user') as 'user' | 'assistant' | 'system',
              content: String(m.content ?? ''),
            })),
            runtimeOpts.model,
          );
          const mappedCalls: AgentToolCallSpec[] = (res.tool_trace ?? []).map((tr, i) => ({
            id: tr.tool_call_id || `trace-${step}-${i}`,
            name: tr.tool,
            arguments: redactArguments(tr.arguments) ?? {},
          }));
          const completedAssistant: AgentTurnMessage = {
            id: assistantTurnId,
            role: 'assistant',
            thinking: '',
            content: res.text,
            toolCalls: mappedCalls,
            toolTrace: res.tool_trace,
          };
          setTurns((prev) => [...prev, completedAssistant]);

          const hasPendingApproval = (res.tool_trace ?? []).some(
            (tr) => tr.status === 'authorization_required' && Boolean(tr.approval_id),
          );
          if (hasPendingApproval || mappedCalls.length === 0) {
            if (hasPendingApproval) {
              setStatusBanner('Awaiting operator decision (approve_once or deny) on governed tool call.');
            }
            break;
          }
          conversation = appendToolResultMessage(
            [
              ...conversation,
              {
                role: 'assistant',
                content: res.text,
                tool_calls: mappedCalls.map((c) => ({
                  id: c.id,
                  function: { name: c.name, arguments: c.arguments },
                })),
              },
            ],
            mappedCalls[0].name,
            res.tool_trace[0]?.result ?? res.text,
          );
        }
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    } finally {
      setStreaming(false);
    }
  };

  const handleApprovalDecision = async (turnId: string, trace: AgentToolTrace, decision: 'approve_once' | 'deny') => {
    if (!trace.approval_id) return;
    setErrorBanner('');
    try {
      const outcome = await approveAgentTool(trace.approval_id, decision);
      const safeResult = redactArguments(
        typeof outcome.result === 'object' && outcome.result !== null
          ? (outcome.result as Record<string, unknown>)
          : { value: outcome.result ?? outcome.status },
      );
      const resultText = JSON.stringify(safeResult ?? outcome);
      setTurns((prev) => [
        ...prev.map((t) =>
          t.id !== turnId
            ? t
            : {
                ...t,
                toolTrace: t.toolTrace?.map((item) =>
                  item.approval_id === trace.approval_id
                    ? { ...item, status: outcome.status, result: outcome.result, approval_id: undefined }
                    : item,
                ),
              },
        ),
        {
          id: `turn-tool-${Date.now()}`,
          role: 'tool',
          toolName: trace.tool,
          thinking: '',
          content: `${decision === 'approve_once' ? 'APPROVED_ONCE' : 'DENIED'}: ${resultText}`,
          toolCalls: [],
        },
      ]);
      setStatusBanner(`Tool ${trace.tool} resolved with ${decision}.`);
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCreateTask = async () => {
    if (!taskTitle.trim()) return;
    setErrorBanner('');
    const proposed = await proposeGovernedTask({
      title: taskTitle.trim(),
      phase: taskPhase,
      workspaceRoot,
      targetFile: targetFile.trim() || 'README.md',
      originalText: beforeSnippet,
      proposedText: afterSnippet,
    });
    const newNode: AgentTaskNode = {
      id: `task-${Date.now()}`,
      title: taskTitle.trim(),
      phase: taskPhase,
      workspaceRoot,
      argsSha256: proposed.argsSha256,
      status: taskPhase === 'propose_edit' ? 'awaiting_approval' : 'pending',
      unifiedDiff: proposed.unifiedDiff,
    };
    setTasks((prev) => [newNode, ...prev]);
    setActiveDiff(proposed.unifiedDiff);
    setStatusBanner(`Task staged (${proposed.proposalStatus}) · sha256 ${proposed.argsSha256.slice(0, 12)}…`);
  };

  const advanceTaskPhase = async (taskId: string) => {
    const target = tasks.find((n) => n.id === taskId);
    if (!target) return;
    setErrorBanner('');

    let verified = true;
    let note = '';

    if (target.phase === 'inspect') {
      const hydrated = await hydrateNiblitMemoryAndSkills(`${target.title} ${memoryQuery}`);
      setMemories(hydrated.memories);
      setSkills(hydrated.skills);
      note = hydrated.sourceNote;
    } else if (target.phase === 'propose_edit') {
      const proposed = await proposeGovernedTask({
        title: target.title,
        phase: 'propose_edit',
        workspaceRoot: target.workspaceRoot,
        targetFile: targetFile.trim() || 'src/services/ollamaAgentLoop.ts',
        originalText: beforeSnippet,
        proposedText: afterSnippet,
      });
      setActiveDiff(proposed.unifiedDiff);
      note = `Staged edit (${proposed.proposalStatus}) · sha256 ${proposed.argsSha256.slice(0, 12)}…`;
    } else if (target.phase === 'verify') {
      const check = await verifyGovernedTask({
        taskId: target.id,
        workspaceRoot: target.workspaceRoot,
        targetFile: targetFile.trim() || 'src/services/ollamaAgentLoop.ts',
        argsSha256: target.argsSha256,
      });
      verified = check.verified;
      note = check.statusNote;
    } else if (target.phase === 'record_memory') {
      const candidate: MemoryCandidate = {
        key: `task:${target.id}`,
        summary: `${target.title} (${target.workspaceRoot}) · sha256=${target.argsSha256.slice(0, 12)}`,
        disposition: 'new',
      };
      const updatedSet = resolveActiveMemorySet(memoryCandidates, candidate);
      setMemoryCandidates(updatedSet);
      const persisted = await recordTaskMemoryOutcome({
        candidate,
        workspaceRoot: target.workspaceRoot,
        argsSha256: target.argsSha256,
      });
      setMemories((prev) => [
        {
          id: `session-note-${target.id}`,
          sourceDocId: target.argsSha256,
          content: candidate.summary,
          memoryType: 'session_task_note',
          disposition: persisted.disposition,
          pinned: true,
        },
        ...prev.filter((item) => item.id !== `session-note-${target.id}`),
      ]);
      note = persisted.statusNote;
    }

    const nextNode = stepTaskPhase(target, verified);
    setTasks((prev) => prev.map((node) => (node.id === taskId ? nextNode : node)));
    setStatusBanner(note || `Task ${target.id} moved to ${nextNode.phase} (${nextNode.status}).`);
  };

  const togglePinMemory = (id: string) => {
    setMemories((prev) => prev.map((m) => (m.id === id ? { ...m, pinned: !m.pinned } : m)));
  };

  return (
    <section className="ollama-workspace" aria-label="Ollama Agentic Coding and Tasking Workspace">
      {/* Pane 1: Model & Runtime Control Bar */}
      <header className="ollama-pane ollama-pane--controls">
        <div className="ollama-pane__head">
          <div>
            <span className="n-console-kicker">PANE 1 · MODEL & RUNTIME CONTROL</span>
            <h2>Local Ollama & Governed Inference</h2>
          </div>
          <div className="n-console-window-actions">
            <span className="n-console-chip">
              {endpointReachable ? 'ENDPOINT REACHABLE' : 'ENDPOINT PROBE / FALLBACK'}
            </span>
            <span className="n-console-chip">NO niblit.approve · PAPER ONLY</span>
          </div>
        </div>

        <div className="ollama-controls-grid">
          <label className="ops-role">
            Endpoint
            <select
              className="ops-select"
              value={runtimeOpts.endpoint}
              onChange={(e) => setRuntimeOpts((prev) => ({ ...prev, endpoint: e.target.value }))}
            >
              {ENDPOINTS.map((ep) => (
                <option key={ep.url} value={ep.url}>
                  {ep.label}
                </option>
              ))}
            </select>
          </label>

          <label className="ops-role">
            Model
            <select
              className="ops-select"
              value={runtimeOpts.model}
              onChange={(e) => setRuntimeOpts((prev) => ({ ...prev, model: e.target.value }))}
            >
              {availableModels.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </select>
          </label>

          <label className="ops-role">
            keep_alive
            <input
              className="ops-select"
              type="text"
              value={runtimeOpts.keepAlive}
              onChange={(e) => setRuntimeOpts((prev) => ({ ...prev, keepAlive: e.target.value }))}
            />
          </label>

          <label className="ops-role">
            num_ctx
            <input
              className="ops-select"
              type="number"
              min={512}
              max={131072}
              step={512}
              value={runtimeOpts.numCtx}
              onChange={(e) => setRuntimeOpts((prev) => ({ ...prev, numCtx: Number(e.target.value) || 4096 }))}
            />
          </label>

          <label className="ops-role">
            temperature
            <input
              className="ops-select"
              type="number"
              min={0}
              max={2}
              step={0.1}
              value={runtimeOpts.temperature}
              onChange={(e) => setRuntimeOpts((prev) => ({ ...prev, temperature: Number(e.target.value) }))}
            />
          </label>

          <label className="ops-role">
            format
            <select
              className="ops-select"
              value={runtimeOpts.formatMode}
              onChange={(e) =>
                setRuntimeOpts((prev) => ({
                  ...prev,
                  formatMode: e.target.value as OllamaRuntimeOptions['formatMode'],
                }))
              }
            >
              <option value="text">default text</option>
              <option value="json">json</option>
              <option value="schema">json schema</option>
            </select>
          </label>
        </div>

        <div className="ollama-binding-strip">
          <span>/api/ps loaded: {loadedModels.length ? loadedModels.join(', ') : 'none reported'}</span>
          <span>
            Binding: {binding ? `pid=${binding.core_pid} · instance=${binding.instance.slice(0, 8)}…` : 'unbound / browser fallback'}
          </span>
        </div>

        {runtimeOpts.formatMode === 'schema' && (
          <label className="ops-role">
            JSON Schema
            <textarea
              className="ops-select ollama-schema-box"
              rows={3}
              value={runtimeOpts.jsonSchemaText}
              onChange={(e) => setRuntimeOpts((prev) => ({ ...prev, jsonSchemaText: e.target.value }))}
            />
          </label>
        )}
      </header>

      {errorBanner && (
        <div className="n-console-error" role="alert">
          {errorBanner}
        </div>
      )}
      {statusBanner && (
        <div className="ops-feedback" role="status">
          {statusBanner}
        </div>
      )}

      <div className="ollama-four-pane-grid">
        {/* Pane 2: Streaming Agentic Chat & Reasoning Stream */}
        <section className="ollama-pane">
          <div className="ollama-pane__head">
            <div>
              <span className="n-console-kicker">PANE 2 · STREAMING CHAT & TOOL TRACE</span>
              <h3>Agentic Reasoning & Execution</h3>
            </div>
            <button
              type="button"
              className="n-console-secondary-button"
              onClick={() => {
                setTurns([]);
                setAccumulator({ thinking: '', content: '', toolCalls: [] });
              }}
            >
              Reset turns
            </button>
          </div>

          <div className="ollama-stream-box">
            {streaming && (
              <div className="ollama-live-frame">
                {accumulator.thinking && (
                  <details open>
                    <summary>Thinking accumulator</summary>
                    <pre>{accumulator.thinking}</pre>
                  </details>
                )}
                <p>{accumulator.content || 'Streaming tokens…'}</p>
              </div>
            )}

            {turns.map((turn) => (
              <article key={turn.id} className={`ollama-turn ollama-turn--${turn.role}`}>
                <header>
                  <strong>{turn.role.toUpperCase()}</strong>
                  {turn.toolName && <code>{turn.toolName}</code>}
                </header>
                {turn.thinking && (
                  <details>
                    <summary>Reasoning trace</summary>
                    <pre>{turn.thinking}</pre>
                  </details>
                )}
                <p>{turn.content}</p>
                {turn.toolTrace && turn.toolTrace.length > 0 && (
                  <div className="ollama-traces">
                    {turn.toolTrace.map((tr, idx) => (
                      <div key={tr.tool_call_id || `${tr.tool}-${idx}`} className="ollama-trace-card">
                        <div>
                          <code>{tr.tool}</code> · <span>{tr.status}</span>
                          {typeof tr.duration_ms === 'number' && <small> ({tr.duration_ms.toFixed(1)} ms)</small>}
                        </div>
                        {tr.arguments && <pre>{JSON.stringify(tr.arguments, null, 2)}</pre>}
                        {tr.status === 'authorization_required' && tr.approval_id && (
                          <div className="n-console-window-actions">
                            <button
                              type="button"
                              className="n-console-primary"
                              onClick={() => void handleApprovalDecision(turn.id, tr, 'approve_once')}
                            >
                              approve_once
                            </button>
                            <button
                              type="button"
                              className="n-console-secondary-button"
                              onClick={() => void handleApprovalDecision(turn.id, tr, 'deny')}
                            >
                              deny
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </article>
            ))}
          </div>

          <div className="ollama-composer">
            <textarea
              rows={2}
              placeholder="Send a prompt or multi-turn coding instruction through the governed stream…"
              value={promptText}
              onChange={(e) => setPromptText(e.target.value)}
            />
            <button
              type="button"
              className="n-console-primary"
              disabled={streaming || !promptText.trim()}
              onClick={() => void handleSendPrompt()}
            >
              {streaming ? 'Streaming…' : 'Send stream'}
            </button>
          </div>
        </section>

        {/* Pane 3: Agentic Coding & Tasking Workbench */}
        <section className="ollama-pane">
          <div className="ollama-pane__head">
            <div>
              <span className="n-console-kicker">PANE 3 · CODING & TASK WORKBENCH</span>
              <h3>Plan → Inspect → Diff → Verify → Memory</h3>
            </div>
          </div>

          <div className="ollama-task-form">
            <label className="ops-role">
              Task title
              <input
                className="ops-select"
                type="text"
                value={taskTitle}
                onChange={(e) => setTaskTitle(e.target.value)}
              />
            </label>
            <div className="ollama-controls-grid">
              <label className="ops-role">
                Phase
                <select
                  className="ops-select"
                  value={taskPhase}
                  onChange={(e) => setTaskPhase(e.target.value as TaskPhase)}
                >
                  {TASK_PHASES.map((p) => (
                    <option key={p} value={p}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ops-role">
                Workspace root
                <select
                  className="ops-select"
                  value={workspaceRoot}
                  onChange={(e) => setWorkspaceRoot(e.target.value)}
                >
                  {WORKSPACE_ROOTS.map((root) => (
                    <option key={root} value={root}>
                      {root}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label className="ops-role">
              Target file path
              <input
                className="ops-select"
                type="text"
                value={targetFile}
                onChange={(e) => setTargetFile(e.target.value)}
              />
            </label>
            <div className="ollama-controls-grid">
              <label className="ops-role">
                Before snippet
                <textarea
                  className="ops-select"
                  rows={2}
                  value={beforeSnippet}
                  onChange={(e) => setBeforeSnippet(e.target.value)}
                />
              </label>
              <label className="ops-role">
                Proposed snippet
                <textarea
                  className="ops-select"
                  rows={2}
                  value={afterSnippet}
                  onChange={(e) => setAfterSnippet(e.target.value)}
                />
              </label>
            </div>
            <button type="button" className="n-console-primary" onClick={() => void handleCreateTask()}>
              Stage governed task & SHA-256 digest
            </button>
          </div>

          <div className="ollama-task-list">
            {tasks.map((node) => (
              <article key={node.id} className="ollama-task-card">
                <div className="ollama-task-card__top">
                  <strong>{node.title}</strong>
                  <span className="n-console-chip">
                    {node.phase} · {node.status}
                  </span>
                </div>
                <small>
                  Root: {node.workspaceRoot} · sha256: <code>{node.argsSha256.slice(0, 16)}…</code>
                </small>
                <div className="n-console-window-actions">
                  {node.unifiedDiff && (
                    <button
                      type="button"
                      className="n-console-secondary-button"
                      onClick={() => setActiveDiff(node.unifiedDiff || '')}
                    >
                      Inspect diff
                    </button>
                  )}
                  {node.status !== 'completed' && (
                    <button
                      type="button"
                      className="n-console-secondary-button"
                      onClick={() => void advanceTaskPhase(node.id)}
                    >
                      Advance phase
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>

          {activeDiff && (
            <div className="ollama-diff-viewer">
              <strong>Unified Diff Preview</strong>
              <pre>{activeDiff}</pre>
            </div>
          )}
        </section>

        {/* Pane 4: Cross-Session Niblit Memory & Skills Inspector */}
        <section className="ollama-pane">
          <div className="ollama-pane__head">
            <div>
              <span className="n-console-kicker">PANE 4 · MEMORY & SKILLS INSPECTOR</span>
              <h3>Cross-Session Hydration & Derivative Key State</h3>
            </div>
            <button
              type="button"
              className="n-console-secondary-button"
              onClick={() => void hydrateContext(memoryQuery)}
            >
              Hydrate
            </button>
          </div>

          <div className="ollama-controls-grid">
            <input
              className="ops-select"
              type="text"
              value={memoryQuery}
              onChange={(e) => setMemoryQuery(e.target.value)}
              placeholder="Search Niblit memory & skills…"
            />
          </div>
          {hydrationNote && <p className="n-console-muted">{hydrationNote}</p>}

          <div className="ollama-memory-list">
            {memories.map((item) => (
              <article key={item.id} className="ollama-memory-card">
                <div className="ollama-task-card__top">
                  <span className={`n-console-chip disposition-${item.disposition}`}>{item.disposition}</span>
                  <button
                    type="button"
                    className="n-console-secondary-button"
                    onClick={() => togglePinMemory(item.id)}
                  >
                    {item.pinned ? 'Unpin' : 'Pin to session'}
                  </button>
                </div>
                <p>{item.content}</p>
              </article>
            ))}
          </div>

          <div className="ollama-skills-strip">
            <strong>Instruction Packs ({skills.length})</strong>
            <div>
              {skills.map((sk) => (
                <span key={sk.name} className="n-console-chip" title={sk.description}>
                  {sk.name}
                </span>
              ))}
            </div>
          </div>
        </section>
      </div>
    </section>
  );
}
