import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  mcpControlApi,
  type McpClientProfile,
  type McpGatewayStatus,
  type McpPrincipal,
  type McpTaskApproval,
  type McpDesktopApproval,
  type McpAuditEvent,
  type McpAgentTask,
  type WorkspaceSelectionSettings,
} from '../services/mcpControlApi';

const WORKSPACES = ['chat', 'code', 'architecture', 'research', 'planning', 'market', 'command', 'learning', 'business', 'construction', 'creativity'];
const ROOTS = [
  { id: 'niblit-core', label: 'Niblit Core', path: 'repositories/Niblit' },
  { id: 'niblit-cloud', label: 'Niblit Cloud', path: 'repositories/niblit-cloud-server' },
  { id: 'niblit-lean', label: 'Lean Algos', path: 'repositories/niblit-lean-algos' },
  { id: 'niblit-gemini', label: 'Gemini MCP', path: 'integrations/niblit-gemini-mcp' },
];
const COMMANDS = ['git_status', 'git_diff', 'git_log', 'pytest', 'pytest_collect', 'python_version', 'python_script', 'node_version', 'cargo_check', 'go_version', 'rg'];
const ROLES = ['niblit.operator', 'niblit.engineering_operator', 'niblit.external_agent'];
const LIMIT_BOUNDS: Record<string, { min: number; max: number }> = {
  max_read_lines: { min: 1, max: 10000 },
  max_read_bytes: { min: 1024, max: 1048576 },
  max_directory_entries: { min: 1, max: 500 },
  max_command_timeout_seconds: { min: 1, max: 120 },
  max_command_output_chars: { min: 1024, max: 40000 },
  max_command_args: { min: 1, max: 32 },
};

export default function McpControlPanel() {
  const [profiles, setProfiles] = useState<McpClientProfile[]>([]);
  const [catalogue, setCatalogue] = useState<{ state: string; resources: string[]; prompts: string[] } | null>(null);
  const [status, setStatus] = useState<McpGatewayStatus | null>(null);
  const [principals, setPrincipals] = useState<McpPrincipal[]>([]);
  const [approvals, setApprovals] = useState<McpTaskApproval[]>([]);
  const [tasks, setTasks] = useState<McpAgentTask[]>([]);
  const [desktopApprovals, setDesktopApprovals] = useState<McpDesktopApproval[]>([]);
  const [auditEvents, setAuditEvents] = useState<McpAuditEvent[]>([]);
  const [settings, setSettings] = useState<WorkspaceSelectionSettings | null>(null);
  const [settingsDigest, setSettingsDigest] = useState('');
  const [selectedWorkspace, setSelectedWorkspace] = useState('code');
  const [selectedRole, setSelectedRole] = useState('niblit.engineering_operator');
  const [auditFilter, setAuditFilter] = useState<'all' | 'allowed' | 'denied'>('all');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const [profileData, gatewayData, principalData, approvalData, taskData, desktopApprovalData, auditData, workspaceData] = await Promise.all([
        mcpControlApi.profiles(),
        mcpControlApi.status(),
        mcpControlApi.principals(),
        mcpControlApi.taskApprovals(),
        mcpControlApi.tasks(),
        mcpControlApi.desktopApprovals(),
        mcpControlApi.auditEvents(),
        mcpControlApi.workspaceSelection(),
      ]);
      setProfiles(profileData.profiles);
      setCatalogue(profileData.catalogue);
      setStatus(gatewayData);
      setPrincipals(principalData.principals);
      setApprovals(approvalData.items);
      setTasks(taskData.tasks);
      setDesktopApprovals(desktopApprovalData.items);
      setAuditEvents(auditData.items);
      setSettings(workspaceData.settings);
      setSettingsDigest(workspaceData.sha256);
      setSelectedWorkspace(workspaceData.settings.default_workspace);
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const selectedCommands = useMemo(
    () => settings?.allowed_command_profiles_by_workspace[selectedWorkspace] ?? [],
    [settings, selectedWorkspace],
  );
  const selectedRoleCommands = useMemo(
    () => settings?.allowed_command_profiles_by_role[selectedRole] ?? [],
    [settings, selectedRole],
  );
  const filteredAuditEvents = useMemo(
    () => filterMcpAuditEvents(auditEvents, auditFilter),
    [auditEvents, auditFilter],
  );

  const patchSettings = (update: (current: WorkspaceSelectionSettings) => WorkspaceSelectionSettings) => {
    setSettings((current) => current ? update(current) : current);
    setMessage('Unsaved workspace changes');
  };

  const toggleRoot = (rootId: string, enabled: boolean) => {
    patchSettings((current) => {
      const allowed = enabled
        ? [...new Set([...current.allowed_root_ids, rootId])]
        : current.allowed_root_ids.filter((item) => item !== rootId);
      const pinned = enabled
        ? [...new Set([...current.pinned_root_ids, rootId])]
        : current.pinned_root_ids.filter((item) => item !== rootId);
      const active = allowed.includes(current.active_root_id)
        ? current.active_root_id : (allowed[0] ?? 'niblit-core');
      const workspaceRoots = Object.fromEntries(Object.entries(current.workspace_roots).map(([workspace, mappedRoot]) => [
        workspace, allowed.includes(mappedRoot) ? mappedRoot : active,
      ]));
      return { ...current, allowed_root_ids: allowed, pinned_root_ids: pinned, active_root_id: active, workspace_roots: workspaceRoots };
    });
  };

  const saveSettings = async () => {
    if (!settings || !settingsDigest) return;
    if (!window.confirm('Save the designated workspace and desktop bounds to Core? This changes persisted operator settings but does not restart any service.')) return;
    setSaving(true);
    setMessage('');
    try {
      const result = await mcpControlApi.saveWorkspaceSelection(settings, settingsDigest);
      setSettings(result.settings);
      setSettingsDigest(result.sha256);
      setMessage(result.audit_recorded ? 'Workspace settings saved and audit recorded.' : 'Settings saved; audit receipt not confirmed.');
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    } finally {
      setSaving(false);
    }
  };

  const handleTaskApproval = async (item: McpTaskApproval, action: 'approve' | 'cancel') => {
    const prompt = action === 'approve'
      ? `Approve step ${item.step_index} (${item.capability}) on ${item.task_id}? This authorizes the step but does not run it.`
      : `Reject this proposal by cancelling the entire task ${item.task_id}? This cannot be undone.`;
    if (!window.confirm(prompt)) return;
    try {
      const result = await mcpControlApi.taskControl(item.task_id, action, action === 'approve' ? item.step_index : undefined);
      if (result.state === 'AWAITING_SIGNED_OPERATOR_APPROVAL') {
        setMessage(`Signed approval challenge ${result.challenge_id ?? 'created'} sent to the enrolled Android authenticator. The step is not approved until its signed response is accepted.`);
      } else {
        setMessage(action === 'approve' ? 'Step approval completed; execution has not started.' : 'Task cancelled.');
      }
      await refresh();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  };

  const handleTaskControl = async (
    task: McpAgentTask,
    action: 'authorize' | 'approve' | 'run' | 'resume' | 'cancel' | 'expire',
    stepIndex?: number,
  ) => {
    const labels = {
      authorize: 'Authorize the stored task plan',
      approve: 'Approve this exact task step',
      run: 'Run the approved task through Core governance',
      resume: 'Resume the checkpointed task',
      cancel: 'Cancel this task',
      expire: 'Expire this stale planned task',
    };
    const detail = `${labels[action]}? Task ${task.id}; ${task.steps.length} step(s)${stepIndex === undefined ? '' : `; step ${stepIndex}`}. Core records a one-time digest-bound approval where required.`;
    if (!window.confirm(detail)) return;
    try {
      const result = await mcpControlApi.taskControl(task.id, action, stepIndex);
      if (result.state === 'AWAITING_SIGNED_OPERATOR_APPROVAL') {
        setMessage(`Signed operator challenge ${result.challenge_id ?? 'created'} sent to the enrolled Android authenticator. ${action} has not been applied yet.`);
      } else {
        setMessage(`${action} completed: ${String(result.state ?? result.error ?? 'Core response received')}`);
      }
      await refresh();
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : String(exc));
    }
  };

  const approvalBindingReady = Boolean(
    status?.desktop_approval_binding.principal_binding
    && status.desktop_approval_binding.canonical_workspace_root_binding
    && status.desktop_approval_binding.target_path_binding
    && status.desktop_approval_binding.content_digest_binding
    && status.desktop_approval_binding.argv_digest_binding
    && status.desktop_approval_binding.single_use
    && status.desktop_approval_binding.ttl_binding,
  );

  return (
    <section className="mcp-control-panel" aria-label="MCP administration">
      <header className="ops-section-head">
        <div>
          <h2>MCP control centre</h2>
          <p className="ops-hint">Core-owned identity, client profiles, workspace selection and governed task approvals. This panel never starts or reloads an MCP service.</p>
        </div>
        <button type="button" className="ops-btn" onClick={() => void refresh()} disabled={loading}>Test gateway health & refresh</button>
      </header>

      {error && <div className="ops-feedback ops-feedback--error" role="alert">{error}</div>}
      {message && <div className="ops-feedback" role="status">{message}</div>}
      {loading && <p className="ops-hint">Reading Core MCP configuration and live gateway health…</p>}

      <div className="ops-caps">
        <article className="ops-cap">
          <header className="ops-cap__head"><span className="ops-cap__name">Gateway health</span><span className={`ops-status ops-status--${status?.gateway_state === 'healthy' ? 'implemented' : 'missing'}`}>{status?.gateway_state ?? 'unknown'}</span></header>
          <p className="ops-cap__contract">{status?.gateway_url ?? 'http://127.0.0.1:8794/mcp'}</p>
          <dl className="ops-cap__meta">
            <div><dt>Health HTTP</dt><dd>{status?.healthz_http_status ?? 'not reached'}</dd></div>
            <div><dt>Identity verifier</dt><dd>{status?.live_health?.identity_configured ? 'configured' : 'not verified'}</dd></div>
            <div><dt>Core reachability</dt><dd>{status?.live_health?.core?.reachable ? 'reachable' : 'not verified'}</dd></div>
            <div><dt>Process profile</dt><dd>{status?.configured_process_profile ?? 'not configured'}</dd></div>
            <div><dt>Configured tool count</dt><dd>{status?.configured_tool_count ?? 'not known'}</dd></div>
            <div><dt>Live tools / sessions</dt><dd>Not enumerated</dd></div>
          </dl>
          <p className="ops-hint">{status?.connected_sessions.detail ?? 'Live client sessions are not observable in this build.'}</p>
        </article>
        <article className="ops-cap">
          <header className="ops-cap__head"><span className="ops-cap__name">Connection model</span><span className="ops-status ops-status--implemented">Transport configured</span></header>
          <p className="ops-cap__contract">Streamable HTTP · {status?.gateway_url ?? 'http://127.0.0.1:8794/mcp'}</p>
          <p className="ops-hint">Local clients may use stdio. The MCP client owns connect/disconnect; Core reports gateway health and configured surfaces, not a fabricated session list.</p>
          <p className="ops-hint">No reconnect, service restart, OAuth scope change or live MCP reload was requested or performed.</p>
          {status?.endpoint_posture && (
            <>
              <p className="ops-hint">
                Declared endpoints: {status.endpoint_posture.counts.loopback ?? 0} loopback · {status.endpoint_posture.counts.tunnel ?? 0} tunnel · {status.endpoint_posture.counts.remote ?? 0} remote
                {' · '}loopback gateway {status.endpoint_posture.gateway_probe.reachable ? 'reachable' : 'not reachable'}
              </p>
              <ul className="insp-list">
                {status.endpoint_posture.declared.map((endpoint) => (
                  <li key={`${endpoint.source}:${endpoint.server_id}`}>
                    <span className={`insp-dot insp-dot--${endpoint.kind === 'loopback' ? 'ok' : endpoint.kind === 'invalid' ? 'bad' : 'warn'}`} />
                    <code>{endpoint.server_id}</code>
                    <span className="insp-list__detail">{endpoint.kind} · {endpoint.host ?? 'no host'}{endpoint.path}</span>
                  </li>
                ))}
              </ul>
              {status.endpoint_posture.mismatch_flags.length > 0 && (
                <p className="ops-hint">Endpoint warnings: {status.endpoint_posture.mismatch_flags.join(', ')}</p>
              )}
            </>
          )}
        </article>
        <article className="ops-cap">
          <header className="ops-cap__head"><span className="ops-cap__name">Core approval binding</span><span className={`ops-status ops-status--${approvalBindingReady ? 'implemented' : 'missing'}`}>{approvalBindingReady ? 'Digest bound' : 'Not verified'}</span></header>
          <dl className="ops-cap__meta">
            <div><dt>Authority</dt><dd>{status?.desktop_approval_binding.authority ?? 'unknown'}</dd></div>
            <div><dt>Principal / tool / TTL / single-use</dt><dd>{status?.desktop_approval_binding.principal_binding && status.desktop_approval_binding.tool_binding && status.desktop_approval_binding.ttl_binding && status.desktop_approval_binding.single_use ? 'bound' : 'not bound'}</dd></div>
            <div><dt>Workspace / target path</dt><dd>{status?.desktop_approval_binding.canonical_workspace_root_binding && status.desktop_approval_binding.target_path_binding ? 'bound' : 'not bound'}</dd></div>
            <div><dt>Content / argv digest</dt><dd>{status?.desktop_approval_binding.content_digest_binding && status.desktop_approval_binding.argv_digest_binding ? 'bound' : 'not bound'}</dd></div>
            <div><dt>Metadata queue</dt><dd>{status?.desktop_approval_binding.queue_enumeration ? 'available' : 'not exposed'}</dd></div>
          </dl>
          <p className="ops-hint">Production mutation approvals are stored by Core and bound to the exact principal, workspace, target/content or command argv. The queue never re-exposes bearer approval IDs.</p>
        </article>
      </div>

      <h3>Client profiles · curated discovery surfaces</h3>
      <div className="ops-caps">
        {profiles.map((profile) => <article className="ops-cap" key={profile.profile_id}>
          <header className="ops-cap__head">
            <span className="ops-cap__name">{profile.display_name}</span>
            <span className={`ops-status ops-status--${profile.enabled ? 'implemented' : 'missing'}`}>{profile.enabled ? 'enabled in config' : 'disabled'}</span>
          </header>
          <p className="ops-cap__contract">{profile.profile_id} · {profile.expected_tool_count} configured tools</p>
          <dl className="ops-cap__meta">
            <div><dt>Client family</dt><dd>{profile.client_family}</dd></div>
            <div><dt>Expected principal (Core-enforced)</dt><dd>{profile.expected_principal_ids.join(', ') || 'not assigned'}</dd></div>
            <div><dt>Transports</dt><dd>{profile.transports.join(', ')}</dd></div>
            <div><dt>Desktop tools</dt><dd>{profile.include_desktop_tools ? 'included in profile' : 'excluded'}</dd></div>
            <div><dt>Default workspace</dt><dd>{profile.default_workspace}</dd></div>
            <div><dt>Allowed roots</dt><dd>{profile.allowed_root_ids.join(', ')}</dd></div>
          </dl>
          <p className="ops-hint">{profile.notes}</p>
        </article>)}
      </div>
      <p className="ops-hint">Profile counts are configured contracts, not proof that a live Gemini, GPT or Freebuff client has connected or negotiated those tools. Core still authenticates every caller and authorizes every call.</p>
      <article className="ops-cap">
        <header className="ops-cap__head"><span className="ops-cap__name">MCP resources and prompts</span><span className="ops-status ops-status--implemented">Source registered</span></header>
        <p className="ops-hint">{catalogue?.state ?? 'Catalogue state not observed'}</p>
        <p><strong>Resources</strong>: {catalogue?.resources.join(' · ') ?? 'not loaded'}</p>
        <p><strong>Prompts</strong>: {catalogue?.prompts.join(' · ') ?? 'not loaded'}</p>
      </article>

      <h3>Principal roles and scopes</h3>
      <div className="ops-table">
        <div className="ops-row ops-row--head"><span>Principal</span><span>Role</span><span>Client</span><span>Scopes</span><span>Workspaces</span><span>State</span></div>
        {principals.map((principal) => <div className="ops-row" key={principal.principal_id}>
          <span className="ops-row__strong">{principal.principal_id}</span>
          <span>{principal.role}</span><span>{principal.client_id}</span>
          <span>{principal.scopes.join(', ')}</span><span>{principal.workspaces.join(', ')}</span>
          <span>{principal.enabled ? 'enabled' : 'disabled'}</span>
        </div>)}
      </div>

      <h3>Designated workspace & desktop bounds</h3>
      {settings && <div className="ops-cap">
        <div className="ops-roles">
          <label className="ops-role">Default workspace
            <select className="ops-select" value={settings.default_workspace} onChange={(event) => { setSelectedWorkspace(event.target.value); patchSettings((current) => ({ ...current, default_workspace: event.target.value })); }}>
              {WORKSPACES.map((workspace) => <option key={workspace} value={workspace}>{workspace}</option>)}
            </select>
          </label>
          <label className="ops-role">Active root
            <select className="ops-select" value={settings.workspace_roots[selectedWorkspace] ?? settings.active_root_id} onChange={(event) => patchSettings((current) => ({ ...current, active_root_id: event.target.value, workspace_roots: { ...current.workspace_roots, [selectedWorkspace]: event.target.value } }))}>
              {ROOTS.filter((root) => settings.allowed_root_ids.includes(root.id)).map((root) => <option key={root.id} value={root.id}>{root.label}</option>)}
            </select>
          </label>
          <label className="ops-role">Workspace whose command policy is being edited
            <select className="ops-select" value={selectedWorkspace} onChange={(event) => setSelectedWorkspace(event.target.value)}>
              {WORKSPACES.map((workspace) => <option key={workspace} value={workspace}>{workspace}</option>)}
            </select>
          </label>
        </div>
        <h4>Allowlisted and pinned repository roots</h4>
        <div className="ops-roles">
          {ROOTS.map((root) => <label className="ops-role" key={root.id}>
            <span><input type="checkbox" checked={settings.allowed_root_ids.includes(root.id)} disabled={settings.allowed_root_ids.length === 1 && settings.allowed_root_ids.includes(root.id)} onChange={(event) => toggleRoot(root.id, event.target.checked)} /> {root.label}</span>
            <span className="ops-role__desc">{root.path}</span>
          </label>)}
        </div>
        <h4>Workspace root mapping</h4>
        <label className="ops-role">{selectedWorkspace} target root
          <select className="ops-select" value={settings.workspace_roots[selectedWorkspace] ?? settings.active_root_id} onChange={(event) => patchSettings((current) => ({ ...current, workspace_roots: { ...current.workspace_roots, [selectedWorkspace]: event.target.value } }))}>
            {ROOTS.filter((root) => settings.allowed_root_ids.includes(root.id)).map((root) => <option key={root.id} value={root.id}>{root.label}</option>)}
          </select>
        </label>
        <h4>Command profiles · {selectedWorkspace}</h4>
        <div className="ops-roles">
          {COMMANDS.map((command) => <label className="ops-role" key={command}>
            <span><input type="checkbox" checked={selectedCommands.includes(command)} onChange={(event) => patchSettings((current) => {
              const existing = current.allowed_command_profiles_by_workspace[selectedWorkspace] ?? [];
              const next = event.target.checked ? [...new Set([...existing, command])] : existing.filter((item) => item !== command);
              return { ...current, allowed_command_profiles_by_workspace: { ...current.allowed_command_profiles_by_workspace, [selectedWorkspace]: next } };
            })} /> {command}</span>
          </label>)}
        </div>
        <h4>Command profiles · role policy</h4>
        <label className="ops-role">Role
          <select className="ops-select" value={selectedRole} onChange={(event) => setSelectedRole(event.target.value)}>
            {ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
          </select>
        </label>
        <div className="ops-roles">
          {COMMANDS.map((command) => <label className="ops-role" key={`${selectedRole}:${command}`}>
            <span><input type="checkbox" checked={selectedRoleCommands.includes(command)} onChange={(event) => patchSettings((current) => {
              const existing = current.allowed_command_profiles_by_role[selectedRole] ?? [];
              const next = event.target.checked ? [...new Set([...existing, command])] : existing.filter((item) => item !== command);
              return { ...current, allowed_command_profiles_by_role: { ...current.allowed_command_profiles_by_role, [selectedRole]: next } };
            })} /> {command}</span>
          </label>)}
        </div>
        <h4>Execution limits</h4>
        <div className="ops-roles">
          {Object.entries(settings.limits).map(([key, value]) => <label className="ops-role" key={key}>
            {key.replace(/_/g, ' ')}
            <input className="ops-select" type="number" value={value} min={LIMIT_BOUNDS[key]?.min ?? 1} max={LIMIT_BOUNDS[key]?.max ?? 1000000} onChange={(event) => patchSettings((current) => ({ ...current, limits: { ...current.limits, [key]: Number(event.target.value) } }))} />
          </label>)}
        </div>
        <p className="ops-hint">Selection order: explicit step/tool → session default → client profile default → persisted setting → governed fallback. These settings never widen the four-root jail or principal permissions.</p>
        <p className="ops-hint">Dirty/untracked trees must be preserved. Reset, clean, stash, checkout, stage or commit remain outside the automatic workflow.</p>
        <button type="button" className="ops-btn" onClick={() => void saveSettings()} disabled={saving}>{saving ? 'Saving…' : 'Save workspace settings'}</button>
      </div>}

      <h3>Core task ledger · live task state</h3>
      <p className="ops-hint">Task state and step checkpoints are read from Core. Plan authorization, each mutating step approval and task execution each require a trusted operator-UI confirmation and a one-time digest-bound Core receipt. Raw approval IDs are never exposed.</p>
      {tasks.length === 0 && <p className="ops-hint">No durable agent tasks are currently recorded.</p>}
      {tasks.map((task) => {
        const terminal = ['COMPLETED', 'FAILED', 'CANCELLED'].includes(task.state);
        const canApproveSteps = ['AUTHORIZED', 'WAITING_FOR_APPROVAL', 'RECOVERY_REQUIRED'].includes(task.state);
        return (
          <article className="ops-cap" key={task.id}>
            <header className="ops-cap__head">
              <span className="ops-cap__name">{task.id}</span>
              <span className={`ops-status ops-status--${terminal ? 'implemented' : 'missing'}`}>{task.state}</span>
            </header>
            <p className="ops-cap__contract">{task.intent}</p>
            <div className="ops-table">
              {task.steps.map((step) => {
                const requiresApproval = step.governance?.side_effect_level !== 'read_only';
                const canApprove = requiresApproval && canApproveSteps
                  && (!step.approved || step.approval_consumed)
                  && ['pending', 'awaiting_approval', 'uncertain'].includes(step.status);
                return (
                  <div className="ops-row" key={step.idx}>
                    <span>#{step.idx} · {step.capability}</span>
                    <span>{step.workspace_id || 'workspace unbound'}</span>
                    <span>{step.status}{step.approved ? (step.approval_consumed ? ' · grant consumed' : ' · grant pending') : ''}</span>
                    <span>{step.governance?.side_effect_level ?? 'risk unclassified'}</span>
                    <span className="ops-row__actions">
                      {canApprove && (
                        <button type="button" className="ops-btn ops-btn--tiny" onClick={() => void handleTaskControl(task, 'approve', step.idx)}>
                          Approve step
                        </button>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
            <div className="ops-row__actions">
              {task.state === 'PLANNED' && (
                <>
                  <button type="button" className="ops-btn ops-btn--small" onClick={() => void handleTaskControl(task, 'authorize')}>
                    Authorize plan
                  </button>
                  <button type="button" className="ops-btn ops-btn--small" onClick={() => void handleTaskControl(task, 'expire')}>
                    Expire plan
                  </button>
                </>
              )}
              {task.state === 'AUTHORIZED' && (
                <button type="button" className="ops-btn ops-btn--small" onClick={() => void handleTaskControl(task, 'run')}>
                  Run task
                </button>
              )}
              {['PAUSED', 'RECOVERY_REQUIRED'].includes(task.state) && (
                <button type="button" className="ops-btn ops-btn--small" onClick={() => void handleTaskControl(task, 'resume')}>
                  Resume task
                </button>
              )}
              {!terminal && (
                <button type="button" className="ops-btn ops-btn--small" onClick={() => void handleTaskControl(task, 'cancel')}>
                  Cancel task
                </button>
              )}
            </div>
          </article>
        );
      })}

      <h3>Task-step approval queue</h3>
      {approvals.length === 0 && <p className="ops-hint">No task steps are currently waiting for approval, or no task approval is observable.</p>}
      {approvals.map((item) => <article className="ops-cap" key={`${item.task_id}:${item.step_index}`}>
        <header className="ops-cap__head"><span className="ops-cap__name">{item.task_id} · step {item.step_index}</span><span className="ops-status ops-status--missing">{item.step_status}</span></header>
        <p className="ops-cap__contract">{item.capability} · task state {item.task_state}</p>
        <p className="ops-hint">Core consumes a one-time receipt bound to the operator principal, task ID, step index, capability/tool, canonical argument digest and workspace. Approving authorizes only this step; a separate task-run confirmation is still required.</p>
        <div className="ops-row__actions">
          <button type="button" className="ops-btn ops-btn--small" onClick={() => void handleTaskApproval(item, 'approve')}>Approve step</button>
          <button type="button" className="ops-btn ops-btn--small" onClick={() => void handleTaskApproval(item, 'cancel')}>Reject / cancel task</button>
        </div>
      </article>)}

      <h3>Core mutation approval queue</h3>
      {desktopApprovals.length === 0 && <p className="ops-hint">No Core-issued desktop or BountyForge approvals are awaiting consumption.</p>}
      {desktopApprovals.map((item) => <article className="ops-cap" key={item.action_digest}>
        <header className="ops-cap__head"><span className="ops-cap__name">{item.tool_name}</span><span className="ops-status ops-status--missing">{item.status}</span></header>
        <p className="ops-cap__contract">{item.principal_id} · expires {new Date(item.expires_at * 1000).toLocaleString()}</p>
        <p className="ops-hint">Workspace: {item.workspace_root}</p>
        <p className="ops-hint">Action SHA-256: {item.action_digest.slice(0, 20)}… · approval ID intentionally not exposed</p>
      </article>)}

      <h3>Refusal and execution audit</h3>
      <div className="ops-row__actions" role="group" aria-label="Filter MCP audit events">
        {(['all', 'allowed', 'denied'] as const).map((filterKey) => (
          <button
            key={filterKey}
            type="button"
            className={`ops-btn ops-btn--tiny ${auditFilter === filterKey ? 'ops-tab--active' : ''}`}
            onClick={() => setAuditFilter(filterKey)}
          >
            {filterKey === 'all' ? `All (${auditEvents.length})` : filterKey === 'allowed' ? 'Allowed / authorized' : 'Denied / other'}
          </button>
        ))}
      </div>
      {filteredAuditEvents.length === 0 && <p className="ops-hint">No matching external MCP audit events are currently recorded or observable.</p>}
      {filteredAuditEvents.slice(0, 40).map((event, index) => <article className="ops-cap" key={`${event.request_id}:${index}`}>
        <header className="ops-cap__head"><span className="ops-cap__name">{event.tool_name || event.capability_id || 'MCP call'}</span><span className={`ops-status ops-status--${event.authorization_outcome === 'allowed' || event.authorization_outcome === 'authorized' ? 'implemented' : 'missing'}`}>{event.authorization_outcome} / {event.execution_outcome}</span></header>
        <p className="ops-cap__contract">{event.at} · {event.principal_id} · {event.role} · {event.workspace_id}</p>
        <p className="ops-hint">Reason: {event.reason_code || '—'} · Trace: {event.trace_id || 'not recorded'} · Request: {event.request_id}</p>
      </article>)}
    </section>
  );
}

export function filterMcpAuditEvents(
  events: McpAuditEvent[],
  filter: 'all' | 'allowed' | 'denied',
): McpAuditEvent[] {
  if (filter === 'all') return events;
  return events.filter((event) => {
    const permitted = event.authorization_outcome === 'allowed' || event.authorization_outcome === 'authorized';
    return filter === 'allowed' ? permitted : !permitted;
  });
}
