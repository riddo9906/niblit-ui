import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import {
  advanceTaskPhase as stepTaskPhase,
  resolveActiveMemorySet,
  type AgentTaskNode,
  type AgentToolCallSpec,
  type MemoryCandidate,
  type MemoryHydrationItem,
  type SkillPackSummary,
  type TaskPhase,
} from '../services/ollamaAgentLoop';
import {
  hydrateNiblitMemoryAndSkills,
  proposeGovernedTask,
  recordTaskMemoryOutcome,
  verifyGovernedTask,
  type OllamaStreamFrame,
} from '../services/ollamaAgenticWorkspaceApi';
import { MODEL_ENDPOINTS, isChatModel, reachableModels } from '../services/modelCatalog';
import {
  cancelLocalTask,
  clearLocalTrace,
  modelsOnEndpoint,
  refreshLocalModels,
  seedSwarmFromInventory,
  setMemberRole,
  setRuntime,
  setSwarm,
  toggleSwarmMember,
  useLocalRuntime,
} from '../state/localRuntimeStore';

const WORKSPACE_ROOTS = [
  'D:\\\\NiblitAIOS\\\\repositories\\\\niblit-ui',
  'D:\\\\NiblitAIOS\\\\repositories\\\\Niblit',
  'D:\\\\NiblitAIOS\\\\repositories\\\\niblit-cloud-server',
  'D:\\\\NiblitAIOS\\\\integrations\\\\freebuff',
  'D:\\\\BountyForge\\\\bountyforge-0.2.0-windows',
];

const TASK_PHASES: TaskPhase[] = ['plan', 'inspect', 'propose_edit', 'verify', 'record_memory'];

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

/** The middle of the coding workspace is the conversation. ChatPage passes it
 * in, so the log and the composer stay one unit with the panels beside them. */
export default function OllamaAgenticWorkspace({
  conversation,
  traceExtra,
}: {
  conversation?: ReactNode;
  traceExtra?: ReactNode;
}) {
  const local = useLocalRuntime();
  const { runtime, inventory, swarm, trace, streaming } = local;

  const [memoryQuery, setMemoryQuery] = useState('niblit governed mcp memory');
  const [memories, setMemories] = useState<MemoryHydrationItem[]>([]);
  const [memoryCandidates, setMemoryCandidates] = useState<MemoryCandidate[]>([]);
  const [skills, setSkills] = useState<SkillPackSummary[]>([]);
  const [hydrationNote, setHydrationNote] = useState('');

  const [tasks, setTasks] = useState<AgentTaskNode[]>([
    {
      id: 'task-init-1',
      title: 'Hydrate workspace memory & verify the stream contract',
      phase: 'inspect',
      workspaceRoot: 'D:\\\\NiblitAIOS\\\\repositories\\\\niblit-ui',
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
  const [statusNote, setStatusNote] = useState('');
  const [errorBanner] = useState('');

  const hydrateContext = useCallback(async (queryStr: string) => {
    const result = await hydrateNiblitMemoryAndSkills(queryStr);
    setMemories(result.memories);
    setSkills(result.skills);
    setHydrationNote(result.sourceNote);
  }, []);

  useEffect(() => {
    void refreshLocalModels();
  }, []);

  useEffect(() => {
    void hydrateContext(memoryQuery);
  }, [hydrateContext, memoryQuery]);

  const endpointModels = modelsOnEndpoint(runtime.endpoint).filter(isChatModel);
  const activeEndpoint = inventory.find((entry) => entry.url === runtime.endpoint);
  const selectable = useMemo(() => reachableModels(inventory), [inventory]);

  const handleCreateTask = async () => {
    if (!taskTitle.trim()) return;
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
    setStatusNote(`Task staged (${proposed.proposalStatus}) · sha256 ${proposed.argsSha256.slice(0, 12)}…`);
  };

  const advanceTaskPhase = async (taskId: string) => {
    const target = tasks.find((node) => node.id === taskId);
    if (!target) return;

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
    setStatusNote(note || `Task ${target.id} moved to ${nextNode.phase} (${nextNode.status}).`);
  };

  const togglePinMemory = (id: string) => {
    setMemories((prev) => prev.map((item) => (item.id === id ? { ...item, pinned: !item.pinned } : item)));
  };

  return (
    <section className="cw-shell" aria-label="Coding workspace">
      <aside className="cw-column cw-column--config" aria-label="Model, swarm and task settings">
        <section className="cw-panel">
          <header className="cw-panel__head">
            <span className="n-console-kicker">MODEL & RUNTIME</span>
            <button
              type="button"
              className="n-console-secondary-button"
              disabled={local.probing}
              onClick={() => void refreshLocalModels()}
            >
              {local.probing ? 'Probing…' : 'Refresh'}
            </button>
          </header>

          <label className="ops-role">
            Endpoint
            <select
              className="ops-select"
              value={runtime.endpoint}
              onChange={(event) => setRuntime({ endpoint: event.target.value })}
            >
              {MODEL_ENDPOINTS.map((entry) => (
                <option key={entry.id} value={entry.url}>
                  {entry.label}
                </option>
              ))}
            </select>
          </label>

          <label className="ops-role">
            Model
            <select
              className="ops-select"
              value={runtime.model}
              disabled={endpointModels.length === 0}
              onChange={(event) => setRuntime({ model: event.target.value })}
            >
              {endpointModels.length === 0 && <option value="">no model on this endpoint</option>}
              {runtime.model && !endpointModels.includes(runtime.model) && (
                <option value={runtime.model}>{runtime.model} (not served here)</option>
              )}
              {endpointModels.map((model) => (
                <option key={model} value={model}>
                  {model}
                </option>
              ))}
            </select>
          </label>

          <p className="cw-note">
            {activeEndpoint?.note
              ? activeEndpoint.note
              : activeEndpoint?.reachable
                ? `Serving ${endpointModels.length} model${endpointModels.length === 1 ? '' : 's'}${activeEndpoint.loaded.length ? ` · loaded ${activeEndpoint.loaded.join(', ')}` : ''}`
                : 'Not probed yet.'}
          </p>

          <div className="cw-pair">
            <label className="ops-role">
              num_ctx
              <input
                className="ops-select"
                type="number"
                min={512}
                max={131072}
                step={512}
                value={runtime.numCtx}
                onChange={(event) => setRuntime({ numCtx: Number(event.target.value) || 4096 })}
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
                value={runtime.temperature}
                onChange={(event) => setRuntime({ temperature: Number(event.target.value) })}
              />
            </label>
          </div>

          <label className="ops-role">
            keep_alive (Ollama only)
            <input
              className="ops-select"
              type="text"
              value={runtime.keepAlive}
              onChange={(event) => setRuntime({ keepAlive: event.target.value })}
            />
          </label>
        </section>

        <section className="cw-panel">
          <header className="cw-panel__head">
            <span className="n-console-kicker">SWARM</span>
            <label className="cw-switch">
              <input
                type="checkbox"
                checked={swarm.enabled}
                onChange={(event) => setSwarm({ enabled: event.target.checked })}
              />
              <span>{swarm.enabled ? 'on' : 'off'}</span>
            </label>
          </header>

          <p className="cw-note">
            One engine. A planner writes a plan, the workers solve the task, the synthesizer merges their drafts into
            the answer you read. With swarm off, one model answers alone.
          </p>

          <div className="cw-pair">
            <label className="ops-role">
              Workers run
              <select
                className="ops-select"
                value={swarm.strategy}
                onChange={(event) => setSwarm({ strategy: event.target.value as 'parallel' | 'sequential' })}
              >
                <option value="parallel">in parallel</option>
                <option value="sequential">one after another</option>
              </select>
            </label>
            <button type="button" className="n-console-secondary-button" onClick={() => seedSwarmFromInventory()}>
              Use all local models
            </button>
          </div>

          <div className="cw-members">
            {selectable.length === 0 && <p className="cw-note">No local model is reachable. Start Ollama or a llama.cpp server.</p>}
            {selectable.map((item) => {
              const id = `${item.endpoint}|${item.model}`;
              const member = swarm.members.find((entry) => entry.id === id);
              return (
                <div key={id} className={member ? 'cw-member is-on' : 'cw-member'}>
                  <label className="cw-member__pick">
                    <input
                      type="checkbox"
                      checked={Boolean(member)}
                      onChange={() => toggleSwarmMember(item.endpoint, item.model)}
                    />
                    <span>
                      <strong>{item.model}</strong>
                      <small>{item.endpointLabel}</small>
                    </span>
                  </label>
                  {member && (
                    <select
                      className="ops-select cw-member__role"
                      value={member.role}
                      onChange={(event) => setMemberRole(id, event.target.value as 'planner' | 'worker' | 'synthesizer')}
                    >
                      <option value="planner">planner</option>
                      <option value="worker">worker</option>
                      <option value="synthesizer">synthesizer</option>
                    </select>
                  )}
                </div>
              );
            })}
          </div>
        </section>

        <details className="cw-panel cw-panel--fold">
          <summary>Task workbench</summary>
          <div className="ollama-task-form">
            <label className="ops-role">
              Task title
              <input className="ops-select" type="text" value={taskTitle} onChange={(event) => setTaskTitle(event.target.value)} />
            </label>
            <div className="cw-pair">
              <label className="ops-role">
                Phase
                <select className="ops-select" value={taskPhase} onChange={(event) => setTaskPhase(event.target.value as TaskPhase)}>
                  {TASK_PHASES.map((phase) => (
                    <option key={phase} value={phase}>
                      {phase}
                    </option>
                  ))}
                </select>
              </label>
              <label className="ops-role">
                Workspace root
                <select className="ops-select" value={workspaceRoot} onChange={(event) => setWorkspaceRoot(event.target.value)}>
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
              <input className="ops-select" type="text" value={targetFile} onChange={(event) => setTargetFile(event.target.value)} />
            </label>
            <label className="ops-role">
              Before snippet
              <textarea className="ops-select" rows={2} value={beforeSnippet} onChange={(event) => setBeforeSnippet(event.target.value)} />
            </label>
            <label className="ops-role">
              Proposed snippet
              <textarea className="ops-select" rows={2} value={afterSnippet} onChange={(event) => setAfterSnippet(event.target.value)} />
            </label>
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
                    <button type="button" className="n-console-secondary-button" onClick={() => setActiveDiff(node.unifiedDiff || '')}>
                      Inspect diff
                    </button>
                  )}
                  {node.status !== 'completed' && (
                    <button type="button" className="n-console-secondary-button" onClick={() => void advanceTaskPhase(node.id)}>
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
        </details>

        <details className="cw-panel cw-panel--fold">
          <summary>Memory & skills · {memories.length}</summary>
          <div className="cw-pair">
            <input
              className="ops-select"
              type="text"
              value={memoryQuery}
              onChange={(event) => setMemoryQuery(event.target.value)}
              placeholder="Search Niblit memory and skills…"
            />
            <button type="button" className="n-console-secondary-button" onClick={() => void hydrateContext(memoryQuery)}>
              Hydrate
            </button>
          </div>
          {hydrationNote && <p className="cw-note">{hydrationNote}</p>}
          <div className="ollama-memory-list">
            {memories.map((item) => (
              <article key={item.id} className="ollama-memory-card">
                <div className="ollama-task-card__top">
                  <span className={`n-console-chip disposition-${item.disposition}`}>{item.disposition}</span>
                  <button type="button" className="n-console-secondary-button" onClick={() => togglePinMemory(item.id)}>
                    {item.pinned ? 'Unpin' : 'Pin to session'}
                  </button>
                </div>
                <p>{item.content}</p>
              </article>
            ))}
          </div>
          <div className="ollama-skills-strip">
            <strong>Instruction packs ({skills.length})</strong>
            <div>
              {skills.map((skill) => (
                <span key={skill.name} className="n-console-chip" title={skill.description}>
                  {skill.name}
                </span>
              ))}
            </div>
          </div>
        </details>
      </aside>

      <main className="cw-column cw-column--main">{conversation}</main>

      <aside className="cw-column cw-column--trace" aria-label="Tool trace">
        <section className="cw-panel cw-panel--trace">
          <header className="cw-panel__head">
            <span className="n-console-kicker">MODEL TRACE</span>
            <div className="n-console-window-actions">
              {streaming && (
                <button type="button" className="n-console-secondary-button" onClick={() => cancelLocalTask()}>
                  Stop
                </button>
              )}
              <button type="button" className="n-console-secondary-button" onClick={() => clearLocalTrace()}>
                Clear
              </button>
            </div>
          </header>

          {local.lastResult && (
            <p className="cw-note">
              Last answer from <code>{local.lastResult.model}</code> · {local.lastResult.mode} ·{' '}
              {local.lastResult.characters} characters · {local.lastResult.toolCalls} tool call(s)
            </p>
          )}
          {local.error && <p className="n-console-error">{local.error}</p>}

          {trace.length === 0 ? (
            <p className="cw-note">No local model task has run yet. Send a stream to fill this trace.</p>
          ) : (
            <div className="cw-trace-list">
              {trace.map((entry) => (
                <article key={entry.id} className={`cw-trace cw-trace--${entry.status}`}>
                  <div className="cw-trace__top">
                    <span className="n-console-chip">{entry.stage}</span>
                    <code>{entry.model}</code>
                    <span className={`chat-tool-trace__status chat-tool-trace__status--${entry.status === 'failed' ? 'error' : entry.status === 'running' ? 'running' : 'success'}`}>
                      {entry.status}
                    </span>
                  </div>
                  <small>
                    {entry.role} · {entry.endpoint}
                    {typeof entry.durationMs === 'number' ? ` · ${Math.round(entry.durationMs)} ms` : ''}
                    {typeof entry.characters === 'number' ? ` · ${entry.characters} chars` : ''}
                  </small>
                  {entry.note && <p className="cw-note">{entry.note}</p>}
                </article>
              ))}
            </div>
          )}
        </section>

        {traceExtra}

        {errorBanner && <p className="n-console-error">{errorBanner}</p>}
        {statusNote && <p className="cw-note">{statusNote}</p>}
      </aside>
    </section>
  );
}
