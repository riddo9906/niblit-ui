import { useCallback, useState } from 'react';
import { controlPlaneApi, type AgentTaskRecord, type CapabilityRecord, type ModelRecord, type ServiceRecord } from '../services/controlPlaneApi';
import { fetchCanonicalModelList, type CanonicalModelList } from '../services/niblitApi';
import { fetchRuntimeDoctor, type RuntimeDoctorReport } from '../services/doctorApi';
import { useResource } from '../lib/useResource';
import { EmptyState, SectionHeader } from '../components/ui/States';
import { StatusDot, statusKind } from '../components/ui/StatusDot';
import { cn } from '../lib/utils';
import McpControlPanel from '../components/McpControlPanel';
import NativeLlmPanel from '../components/NativeLlmPanel';

/**
 * Control plane workspace.
 *
 * Every control calls a real endpoint and reports the outcome the server
 * returned. When an operation is refused the refusal is displayed verbatim;
 * nothing is optimistically marked as done.
 */

type Tab = 'models' | 'services' | 'capabilities' | 'architecture' | 'audit' | 'doctor' | 'tasks' | 'mcp';

interface Feedback {
  kind: 'ok' | 'error';
  text: string;
}

export default function ControlPlanePage() {
  const [tab, setTab] = useState<Tab>('models');
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const models = useResource(() => controlPlaneApi.models(), { intervalMs: 30000 });
  const modelList = useResource(() => fetchCanonicalModelList(), { intervalMs: 30000 });
  const services = useResource(() => controlPlaneApi.services(), { intervalMs: 15000 });
  const capabilities = useResource(() => controlPlaneApi.capabilities(), { intervalMs: 60000 });
  const architecture = useResource(() => controlPlaneApi.architecture(), { intervalMs: 0 });
  const audit = useResource(() => controlPlaneApi.audit(60), { intervalMs: 30000 });
  const doctor = useResource<RuntimeDoctorReport>(() => fetchRuntimeDoctor(), { intervalMs: 60000 });
  const tasks = useResource(() => controlPlaneApi.tasks(), { intervalMs: 15000 });
  const coreRuntime = useResource(() => controlPlaneApi.coreRuntimeStatus(), { intervalMs: 15000 });

  const act = useCallback(async (label: string, work: () => Promise<unknown>) => {
    setFeedback({ kind: 'ok', text: `${label}…` });
    try {
      const result = await work();
      setFeedback({ kind: 'ok', text: `${label}: ${summarise(result)}` });
    } catch (exc) {
      setFeedback({ kind: 'error', text: `${label} failed — ${exc instanceof Error ? exc.message : String(exc)}` });
    }
  }, []);

  const tabs: Array<{ id: Tab; label: string; meta?: string }> = [
    { id: 'models', label: 'Models', meta: modelList.data ? `${modelList.data.data.length}` : undefined },
    { id: 'services', label: 'Services', meta: services.data ? `${services.data.healthy}/${services.data.services.length}` : undefined },
    { id: 'capabilities', label: 'Capabilities', meta: capabilities.data ? `${capabilities.data.enabled} enabled` : undefined },
    { id: 'architecture', label: 'Architecture' },
    { id: 'audit', label: 'Audit' },
    { id: 'doctor', label: 'Doctor', meta: doctor.data ? doctor.data.status : undefined },
    { id: 'tasks', label: 'Tasks', meta: tasks.data ? `${tasks.data.tasks.length} durable` : undefined },
    { id: 'mcp', label: 'MCP', meta: 'clients · workspace · approvals' },
  ];

  return (
    <div className="ops-page">
      <header className="ops-header">
        <div>
          <h1 className="ops-title">Control plane</h1>
          <p className="ops-sub">Live administration of the running Niblit system. Every action returns the backend's own outcome.</p>
        </div>
        <button type="button" className="ops-btn" onClick={() => void act('Verify architecture', () => controlPlaneApi.verifyArchitecture())}>
          Verify architecture
        </button>
      </header>

      {feedback && (
        <div className={cn('ops-feedback', `ops-feedback--${feedback.kind}`)} role="status">
          {feedback.text}
        </div>
      )}

      <nav className="ops-tabs" aria-label="Control plane sections">
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            className={cn('ops-tab', tab === entry.id && 'ops-tab--active')}
            onClick={() => setTab(entry.id)}
          >
            {entry.label}
            {entry.meta && <span className="ops-tab__meta">{entry.meta}</span>}
          </button>
        ))}
      </nav>

      {tab === 'models' && (
        <section>
          <SectionHeader
            title="Core model list"
            meta={modelList.data ? `${modelList.data.data.length} executable · ${modelList.data.schema}` : undefined}
          />
          {modelList.error && <EmptyState kind="unavailable" title="Core model list unreachable" hint={modelList.error} />}
          {modelList.data && <CanonicalModelTable payload={modelList.data} />}

          <SectionHeader
            title="GGUF models"
            meta={models.data ? `${models.data.models.length} registered · ${models.data.runtime.available ? 'runtime reachable' : models.data.runtime.error ?? 'runtime unavailable'}` : undefined}
          >
            <button
              type="button"
              className="ops-btn ops-btn--small"
              onClick={() => void act('Discover models', () => controlPlaneApi.discover()).then(() => models.reload())}
            >
              Discover
            </button>
          </SectionHeader>
          <article className="ops-cap">
            <header className="ops-cap__head">
              <span className="ops-cap__name">Routed inference identity</span>
              <StatusDot
                kind={coreRuntime.data?.runtime?.inference_route?.cloud_runtime?.status === 'reachable' ? 'ok' : 'warn'}
                label={coreRuntime.data?.runtime?.inference_route?.cloud_runtime?.status ?? 'status unavailable'}
              />
            </header>
            <div className="ops-table">
              <div className="ops-row"><span>Core provider</span><span>{coreRuntime.data?.runtime?.active_provider ?? 'unknown'}</span></div>
              <div className="ops-row"><span>Core local model manager</span><span>{coreRuntime.data?.runtime?.local_model_manager?.active_model ?? 'not reported'}</span></div>
              <div className="ops-row"><span>Inference backend</span><span>{coreRuntime.data?.runtime?.inference_route?.backend_url ?? 'not configured'}</span></div>
              <div className="ops-row"><span>Cloud default model</span><span>{coreRuntime.data?.runtime?.inference_route?.cloud_runtime?.default_model ?? coreRuntime.data?.runtime?.inference_route?.cloud_runtime?.reason ?? 'not reported'}</span></div>
            </div>
            <p className="ops-hint">Provider identity, local model-manager selection and Cloud's routed default are distinct fields. This status probe reads Cloud's loopback runtime contract; it does not load or switch models.</p>
            {coreRuntime.error && <p className="ops-hint">Core runtime status: {coreRuntime.error}</p>}
          </article>
          {models.error && <EmptyState kind="unavailable" title="Model registry unreachable" hint={models.error} />}
          {models.data && (
            <div className="ops-table">
              <div className="ops-row ops-row--head">
                <span>Model</span>
                <span>Quant</span>
                <span>Context</span>
                <span>Size</span>
                <span>State</span>
                <span>Actions</span>
              </div>
              {models.data.models.map((model) => (
                <ModelRow key={model.model_id} model={model} act={act} reload={models.reload} />
              ))}
              {!models.data.models.length && <EmptyState title="No models registered" hint="Run Discover to scan the configured model roots." />}
            </div>
          )}

          <SectionHeader title="Cognitive roles" meta="Routing resolves a role to a model and states why" />
          {models.data && (
            <div className="ops-roles">
              {Object.entries(models.data.roles).map(([role, entry]) => (
                <div key={role} className="ops-role">
                  <div className="ops-role__name">{role}</div>
                  <div className="ops-role__desc">{entry.description}</div>
                  <select
                    className="ops-select"
                    disabled={!models.data || !models.data.models.some((model) => model.enabled && model.exists)}
                    value={entry.model_id ?? ''}
                    onChange={(event) =>
                      void act(`Assign ${role}`, () => controlPlaneApi.assignRole(role, event.target.value || null)).then(() => models.reload())
                    }
                  >
                    <option value="">— unassigned —</option>
                    {models.data?.models
                      .filter((model) => model.enabled && model.exists)
                      .map((model) => (
                        <option key={model.model_id} value={model.model_id}>
                          {model.display_name}
                        </option>
                      ))}
                  </select>
                  <StatusDot kind={entry.resolved ? 'ok' : 'warn'} label={entry.resolved ? 'resolved' : 'fallback'} />
                </div>
              ))}
            </div>
          )}
          <NativeLlmPanel />
        </section>
      )}

      {tab === 'services' && (
        <section>
          <SectionHeader title="Services" meta={services.data ? `${services.data.healthy} healthy · ${services.data.offline} offline` : undefined} />
          {services.error && <EmptyState kind="unavailable" title="Supervisor unreachable" hint={services.error} />}
          {services.data && (
            <div className="ops-table">
              <div className="ops-row ops-row--head">
                <span>Service</span>
                <span>Port</span>
                <span>State</span>
                <span>Detail</span>
                <span>PID</span>
                <span>Actions</span>
              </div>
              {services.data.services.map((service) => (
                <ServiceRow key={service.service_id} service={service} act={act} reload={services.reload} />
              ))}
            </div>
          )}
          <p className="ops-hint">
            A service with no launch command is observed but cannot be started from here; the supervisor reports
            <code> unmanaged </code>rather than pretending it controls the process.
          </p>
        </section>
      )}

      {tab === 'capabilities' && (
        <section>
          <SectionHeader title="Capabilities" meta={capabilities.data ? `${capabilities.data.available} available · ${capabilities.data.enabled} enabled` : undefined} />
          {capabilities.error && <EmptyState kind="unavailable" title="Capability registry unreachable" hint={capabilities.error} />}
          {capabilities.data && (
            <div className="ops-caps">
              {capabilities.data.capabilities.map((capability) => (
                <CapabilityCard key={capability.capability_id} capability={capability} act={act} reload={capabilities.reload} />
              ))}
            </div>
          )}
        </section>
      )}

      {tab === 'architecture' && (
        <section>
          <SectionHeader
            title="Architecture conformance"
            meta={architecture.data?.last_verification?.verified ? `verified ${String(architecture.data.last_verification.verified_at ?? '')}` : 'not yet verified'}
          />
          {architecture.error && <EmptyState kind="unavailable" title="Conformance registry unreachable" hint={architecture.error} />}
          {architecture.data && !architecture.data.last_verification.verified && (
            <EmptyState title="Not verified yet" hint="Run “Verify architecture” to map every node against the repositories." />
          )}
          {architecture.data?.last_verification?.verified && (
            <>
              <div className="ops-counts">
                {Object.entries(architecture.data.last_verification.counts ?? {}).map(([status, count]) => (
                  <div key={status} className={cn('ops-count', `ops-count--${status}`)}>
                    <span className="ops-count__value">{count}</span>
                    <span className="ops-count__label">{status}</span>
                  </div>
                ))}
              </div>
              <div className="ops-table">
                <div className="ops-row ops-row--head">
                  <span>Node</span>
                  <span>Layer</span>
                  <span>Manager</span>
                  <span>Class</span>
                  <span>Status</span>
                  <span>Checks</span>
                </div>
                {(architecture.data.last_verification.nodes ?? []).map((node) => {
                  const record = node as unknown as Record<string, unknown>;
                  return (
                    <div key={String(record.node_id)} className="ops-row">
                      <span title={String(record.node_id)}>{String(record.node_id)}</span>
                      <span>L{String(record.layer)}</span>
                      <span>{String(record.manager)}</span>
                      <span>{String(record.capability_class)}</span>
                      <span className={cn('ops-status', `ops-status--${String(record.status)}`)}>{String(record.status)}</span>
                      <span>
                        {String(record.resolved)}/{String(record.checks)}
                      </span>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </section>
      )}

      {tab === 'audit' && (
        <section>
          <SectionHeader title="Audit trail" meta={audit.data ? `${audit.data.entries.length} entries` : undefined} />
          {audit.error && <EmptyState kind="unavailable" title="Audit log unreachable" hint={audit.error} />}
          {audit.data && (
            <div className="ops-audit">
              {audit.data.entries.map((entry) => (
                <div key={entry.seq} className="ops-audit__row">
                  <span className="ops-audit__time">{entry.at}</span>
                  <span className="ops-audit__action">{entry.action}</span>
                  <span className="ops-audit__target">{entry.target}</span>
                  <span className={cn('ops-status', `ops-status--${entry.outcome === 'ok' ? 'implemented' : 'missing'}`)}>{entry.outcome}</span>
                </div>
              ))}
              {!audit.data.entries.length && <EmptyState title="No administrative actions yet" />}
            </div>
          )}
        </section>
      )}

      {tab === 'doctor' && (
        <section>
          <SectionHeader
            title="Runtime doctor"
            meta={doctor.data ? doctor.data.schema + ' · rev ' + doctor.data.config_revision + ' · ' + doctor.data.status : undefined}
          >
            <button
              type="button"
              className="ops-btn ops-btn--small"
              disabled={doctor.loading}
              aria-busy={doctor.loading}
              onClick={() => doctor.reload()}
            >
              {doctor.loading ? 'Checking…' : 'Run check'}
            </button>
          </SectionHeader>
          {doctor.error && <EmptyState kind="unavailable" title="Doctor endpoint unavailable" hint={doctor.error} />}
          {doctor.loading && !doctor.data && <p className="ops-hint" role="status">Loading the live supervisor report…</p>}
          {doctor.data && (
            <div className="ops-stack ops-doctor-layout">
              <div className="ops-doctor-summary" role="status">
                <strong>Status: {doctor.data.status}</strong>
                <span>Failures: {doctor.data.failures.length}</span>
                <span>Warnings: {doctor.data.warnings?.length ?? 0}</span>
                <span>Observed: <time dateTime={doctor.data.observed_at}>{doctor.data.observed_at}</time></span>
              </div>
              {(doctor.data.warnings?.length ?? 0) > 0 && (
                <pre className="ops-doctor-failures" role="status">Runtime/container warnings:\n{doctor.data.warnings?.join('\n')}</pre>
              )}
              <div className="ops-doctor-order">
                <strong>Dependency order</strong>
                <ol>
                  {doctor.data.dependency_order.map((dependency) => <li key={dependency}>{dependency}</li>)}
                </ol>
              </div>
              {doctor.data.failures.length > 0 && (
                <pre className="ops-doctor-failures" role="alert">{doctor.data.failures.join('\n')}</pre>
              )}
              <section className="ops-doctor-section">
                <h3>Dependency checks</h3>
                <div className="ops-table ops-doctor-table ops-doctor-dependencies">
                  <div className="ops-row ops-row--head">
                    <span>Dependency</span><span>Kind</span><span>Required</span><span>State</span><span>HTTP</span><span>Blocked by</span>
                  </div>
                  {doctor.data.dependencies.map((dep) => (
                    <div className="ops-row" key={dep.dependency}>
                      <span data-label="Dependency">{dep.dependency}</span>
                      <span data-label="Kind">{dep.kind}</span>
                      <span data-label="Required">{dep.required ? 'yes' : 'no'}</span>
                      <span data-label="State">{dep.state}</span>
                      <span data-label="HTTP">{dep.http ?? '—'}</span>
                      <span data-label="Blocked by">{dep.blocked_by.length ? dep.blocked_by.join(', ') : '—'}</span>
                    </div>
                  ))}
                </div>
              </section>
              <section className="ops-doctor-section">
                <h3>Managed services</h3>
                <div className="ops-table ops-doctor-table ops-doctor-services">
                  <div className="ops-row ops-row--head">
                    <span>Service</span><span>Port</span><span>Recorded PID</span><span>Listener PID</span><span>Identity</span><span>Health</span>
                  </div>
                  {doctor.data.managed_services.map((svc) => (
                    <div className="ops-row" key={svc.service}>
                      <span data-label="Service">{svc.service}</span>
                      <span data-label="Port">{svc.port ?? '—'}</span>
                      <span data-label="Recorded PID">{svc.recorded_pid ?? '—'}</span>
                      <span data-label="Listener PID">{svc.listener_pid ?? '—'}</span>
                      <span data-label="Identity">{svc.identity_ok ? svc.identity_reason ?? 'verified' : svc.identity_reason ?? 'mismatch'}</span>
                      <span data-label="Health">{svc.health ? 'healthy' : 'unhealthy'}</span>
                    </div>
                  ))}
                </div>
              </section>
              <section className="ops-doctor-section">
                <h3>Docker containers · {doctor.data.container_status ?? 'not reported'}</h3>
                <div className="ops-table ops-doctor-table">
                  <div className="ops-row ops-row--head">
                    <span>Container</span><span>Role</span><span>State</span><span>Health</span><span>Status</span>
                  </div>
                  {(doctor.data.containers ?? []).map((container) => (
                    <div className="ops-row" key={container.name}>
                      <span data-label="Container">{container.name}</span>
                      <span data-label="Role">{container.role}</span>
                      <span data-label="State">{container.state}</span>
                      <span data-label="Health">{container.health}</span>
                      <span data-label="Status">{container.status}</span>
                    </div>
                  ))}
                  {(doctor.data.containers ?? []).length === 0 && (
                    <div className="ops-row"><span>Docker container state unavailable</span></div>
                  )}
                </div>
              </section>
            </div>
          )}
        </section>
      )}
      {tab === 'tasks' && (
        <section>
          <SectionHeader title="Durable agent tasks" meta={tasks.data ? `${tasks.data.tasks.length} recorded` : undefined}>
            <button type="button" className="ops-btn ops-btn--small" disabled={tasks.loading} onClick={() => tasks.reload()}>
              {tasks.loading ? 'Refreshing…' : 'Refresh tasks'}
            </button>
          </SectionHeader>
          {tasks.error && <EmptyState kind="unavailable" title="Core task ledger unreachable" hint={tasks.error} />}
          {tasks.data && tasks.data.tasks.length > 0 && (
            <div className="ops-counts">
              {Object.entries(summarizeDurableTaskStates(tasks.data.tasks)).map(([stateKey, count]) => (
                <div key={stateKey} className={cn('ops-count', `ops-count--${stateKey.toLowerCase()}`)}>
                  <span className="ops-count__value">{count}</span>
                  <span className="ops-count__label">{stateKey}</span>
                </div>
              ))}
            </div>
          )}
          {tasks.data?.tasks.map((task: AgentTaskRecord) => (
            <article className="ops-cap" key={task.id}>
              <header className="ops-cap__head">
                <span className="ops-cap__name">{task.id}</span>
                <StatusDot kind={task.state === 'COMPLETED' ? 'ok' : task.state === 'FAILED' || task.state === 'CANCELLED' ? 'danger' : 'warn'} label={task.state} />
              </header>
              <p className="ops-cap__contract">{task.intent}</p>
              <div className="ops-table">
                {task.steps.map((step) => (
                  <div className="ops-row" key={step.idx}>
                    <span>#{step.idx} · {step.capability}</span>
                    <span>{step.workspace_id || 'workspace unbound'}</span>
                    <span>{step.status}</span>
                    <span>{step.approved ? (step.approval_consumed ? 'one-time grant consumed' : 'one-time grant pending execution') : 'no step grant'}</span>
                  </div>
                ))}
              </div>
            </article>
          ))}
          {tasks.data && tasks.data.tasks.length === 0 && <EmptyState title="No durable tasks" hint="Task plans appear here after Core records them." />}
          <p className="ops-hint">Task control and operator confirmation are available in the MCP tab. This view is read-only and reflects Core's persisted checkpoints.</p>
        </section>
      )}
      {tab === 'mcp' && <McpControlPanel />}
    </div>
  );
}

export function CanonicalModelTable({ payload }: { payload: CanonicalModelList }) {
  return (
    <div className="ops-table" aria-label="Core canonical model list">
      <div className="ops-row ops-row--head">
        <span>Model ID</span>
        <span>Object</span>
        <span>Owned by</span>
        <span>Availability</span>
        <span>Source</span>
      </div>
      {payload.data.map((model) => (
        <div className="ops-row" key={model.id}>
          <span className="ops-row__strong"><code>{model.id}</code></span>
          <span>{model.object || 'model'}</span>
          <span>{model.owned_by || '—'}</span>
          <span>{model.availability || '—'}</span>
          <span>{model.source || '—'}</span>
        </div>
      ))}
      {!payload.data.length && (
        <div className="ops-row"><span>No executable models reported by Core.</span></div>
      )}
    </div>
  );
}

export function summarizeDurableTaskStates(tasks: AgentTaskRecord[]): Record<string, number> {
  return tasks.reduce<Record<string, number>>((acc, item) => {
    acc[item.state] = (acc[item.state] ?? 0) + 1;
    return acc;
  }, {});
}

function summarise(value: unknown): string {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    for (const key of ['reason', 'detail', 'verified', 'state']) {
      if (record[key] !== undefined && typeof record[key] !== 'object') return String(record[key]);
    }
    return 'completed';
  }
  return String(value);
}

function ModelRow({ model, act, reload }: { model: ModelRecord; act: ActFn; reload: () => void }) {
  const missing = !model.exists;
  return (
    <div className="ops-row">
      <span className="ops-row__strong" title={`${model.path}\n${model.sha256 ?? 'digest not computed'}\narchitecture ${model.architecture ?? 'unknown'}`}>
        {model.display_name}
        <span className="ops-row__sub">
          {model.architecture ?? 'unknown arch'} · {model.sha256 ? `sha256 ${model.sha256.slice(0, 12)}` : 'digest not computed'}
        </span>
      </span>
      <span>{model.quantisation ?? '—'}</span>
      <span>{model.context_length ?? '—'}</span>
      <span>{model.size_human}</span>
      <span className="ops-row__state">
        <StatusDot kind={missing ? 'danger' : model.loaded ? 'ok' : model.enabled ? 'warn' : 'idle'} />
        {missing ? 'file missing' : model.loaded ? 'loaded' : model.enabled ? 'available' : 'disabled'}
      </span>
      <span className="ops-row__actions">
        <button type="button" className="ops-btn ops-btn--tiny" disabled={missing || model.enabled} onClick={() => void act('Enable', () => controlPlaneApi.modelAction(model.model_id, 'enable')).then(reload)}>
          Enable
        </button>
        <button type="button" className="ops-btn ops-btn--tiny" disabled={!model.enabled} onClick={() => void act('Disable', () => controlPlaneApi.modelAction(model.model_id, 'disable')).then(reload)}>
          Disable
        </button>
        <button type="button" className="ops-btn ops-btn--tiny" disabled={missing || !model.enabled || model.loaded} onClick={() => void act('Load', () => controlPlaneApi.modelAction(model.model_id, 'load')).then(reload)}>
          Load
        </button>
        <button type="button" className="ops-btn ops-btn--tiny" disabled={!model.loaded} onClick={() => void act('Unload', () => controlPlaneApi.modelAction(model.model_id, 'unload')).then(reload)}>
          Unload
        </button>
      </span>
    </div>
  );
}

function ServiceRow({ service, act, reload }: { service: ServiceRecord; act: ActFn; reload: () => void }) {
  return (
    <div className="ops-row">
      <span className="ops-row__strong">{service.display_name}</span>
      <span>{service.port ?? '—'}</span>
      <span className="ops-row__state">
        <StatusDot status={service.state} />
        {service.state}
      </span>
      <span className="ops-row__detail" title={service.detail}>
        {service.detail}
      </span>
      <span>{service.pid ?? '—'}</span>
      <span className="ops-row__actions">
        <button type="button" className="ops-btn ops-btn--tiny" onClick={() => void act('Probe', () => controlPlaneApi.serviceAction(service.service_id, 'probe')).then(reload)}>
          Probe
        </button>
        <button
          type="button"
          className="ops-btn ops-btn--tiny"
          disabled={!service.managed || Boolean(service.pid) || ['healthy', 'ready', 'listening'].includes(service.state.toLowerCase())}
          title={!service.managed ? 'No launch command configured' : service.pid ? 'Service already has a recorded PID' : 'Start the configured process'}
          onClick={() => void act('Start', () => controlPlaneApi.serviceAction(service.service_id, 'start')).then(reload)}
        >
          Start
        </button>
        <button
          type="button"
          className="ops-btn ops-btn--tiny"
          disabled={!service.managed || !service.pid}
          title={!service.managed ? 'External services are observation-only' : !service.pid ? 'No managed PID is recorded' : 'Stop the verified managed service'}
          onClick={() => void act('Stop', () => controlPlaneApi.serviceAction(service.service_id, 'stop')).then(reload)}>
          Stop
        </button>
      </span>
    </div>
  );
}

function CapabilityCard({ capability, act, reload }: { capability: CapabilityRecord; act: ActFn; reload: () => void }) {
  const kind = statusKind(capability.health);
  return (
    <article className="ops-cap">
      <header className="ops-cap__head">
        <span className="ops-cap__name">{capability.display_name}</span>
        <StatusDot kind={kind} />
      </header>
      <p className="ops-cap__contract">{capability.contract}</p>
      <dl className="ops-cap__meta">
        <div>
          <dt>Provider</dt>
          <dd>{capability.provider}</dd>
        </div>
        <div>
          <dt>Category</dt>
          <dd>{capability.category}</dd>
        </div>
        <div>
          <dt>Permissions</dt>
          <dd>{capability.permissions.length ? capability.permissions.join(', ') : 'none'}</dd>
        </div>
        <div>
          <dt>Observed</dt>
          <dd>{capability.detail}</dd>
        </div>
      </dl>
      <button
        type="button"
        className="ops-btn ops-btn--small"
        disabled={!capability.enabled && !capability.available}
        onClick={() => void act(`${capability.enabled ? 'Disable' : 'Enable'} ${capability.capability_id}`, () => controlPlaneApi.toggleCapability(capability.capability_id, !capability.enabled)).then(reload)}
      >
        {capability.enabled ? 'Disable' : 'Enable'}
      </button>
    </article>
  );
}

type ActFn = (label: string, work: () => Promise<unknown>) => Promise<void>;
