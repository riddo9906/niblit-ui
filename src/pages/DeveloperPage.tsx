import { controlPlaneApi, type AgentTaskRecord, type ServiceRecord } from '../services/controlPlaneApi';
import { mcpControlApi, type McpGatewayStatus } from '../services/mcpControlApi';
import { useResource } from '../lib/useResource';
import { StatusDot } from '../components/ui/StatusDot';

function stateLabel(value: string | undefined): string {
  return value?.trim() || 'unknown';
}

function errorText(error: string | null): string {
  return error ? `Unavailable: ${error}` : 'Awaiting first observation';
}

export default function DeveloperPage() {
  const services = useResource(() => controlPlaneApi.services(), { intervalMs: 10000 });
  const runtime = useResource(() => controlPlaneApi.coreRuntimeStatus(), { intervalMs: 10000 });
  const tasks = useResource(() => controlPlaneApi.tasks(), { intervalMs: 10000 });
  const mcp = useResource<McpGatewayStatus>(() => mcpControlApi.status(), { intervalMs: 15000 });

  const serviceNodes: ServiceRecord[] = services.data?.services ?? [];
  const taskRows: AgentTaskRecord[] = tasks.data?.tasks ?? [];
  const runtimeState = runtime.data?.runtime;
  const mcpState = mcp.data?.gateway_state;

  return (
    <div className="ops-page developer-page">
      <header className="ops-header">
        <div>
          <p className="launcher__eyebrow">ENGINEERING · READ-ONLY</p>
          <h1 className="ops-title">Developer execution plane</h1>
          <p className="ops-sub">Live observations from Core, managed services, durable tasks, and the MCP gateway. This view does not execute changes.</p>
        </div>
        <span className="ops-badge">Developer Mode</span>
      </header>

      <section className="ops-stack" aria-label="Runtime overview">
        <article className="ops-cap">
          <header className="ops-cap__head">
            <span className="ops-cap__name">Core runtime</span>
            <StatusDot status={stateLabel(runtimeState?.runtime_mode ?? (runtime.error ? 'offline' : 'unknown'))} />
          </header>
          <div className="ops-table">
            <div className="ops-row"><span>Mode</span><span>{stateLabel(runtimeState?.runtime_mode)}</span></div>
            <div className="ops-row"><span>Provider</span><span>{stateLabel(runtimeState?.active_provider)}</span></div>
            <div className="ops-row"><span>Inference route</span><span>{stateLabel(runtimeState?.inference_route?.backend_url ?? undefined)}</span></div>
          </div>
          {runtime.error && <p className="ops-hint" role="status">{errorText(runtime.error)}</p>}
        </article>

        <article className="ops-cap">
          <header className="ops-cap__head">
            <span className="ops-cap__name">Managed services</span>
            <span>{services.data ? `${services.data.healthy} healthy · ${services.data.offline} offline` : stateLabel(services.error ? 'unavailable' : 'unknown')}</span>
          </header>
          {services.error && <p className="ops-hint" role="status">{errorText(services.error)}</p>}
          {services.data && (
            <div className="ops-table">
              <div className="ops-row ops-row--head"><span>Service</span><span>State</span><span>Endpoint</span><span>Latency</span></div>
              {serviceNodes.map((service) => (
                <div className="ops-row" key={service.service_id}>
                  <span>{service.display_name}</span>
                  <span>{service.state}</span>
                  <span>{service.host}{service.port ? `:${service.port}` : ''}{service.health_path ?? ''}</span>
                  <span>{service.latency_ms == null ? '—' : `${service.latency_ms.toFixed(1)} ms`}</span>
                </div>
              ))}
              {!serviceNodes.length && <div className="ops-row"><span>No service observations returned</span></div>}
            </div>
          )}
        </article>
      </section>

      <section className="ops-stack" aria-label="Topology and MCP">
        <article className="ops-cap">
          <header className="ops-cap__head"><span className="ops-cap__name">Observed topology</span><span>Node inventory only</span></header>
          <p className="ops-hint">Service rows below are independently probed observations. No call edges are inferred because the current services endpoint does not report live connection edges.</p>
          <div className="ops-table">
            <div className="ops-row ops-row--head"><span>Node</span><span>Kind</span><span>State</span><span>Source</span></div>
            <div className="ops-row"><span>Niblit Core</span><span>orchestrator</span><span>{runtime.error ? 'unavailable' : stateLabel(runtimeState?.runtime_mode ? 'observed' : 'unknown')}</span><span>/api/status</span></div>
            {serviceNodes.map((service) => (
              <div className="ops-row" key={`node-${service.service_id}`}>
                <span>{service.display_name}</span><span>{service.kind}</span><span>{service.state}</span><span>/{service.health_path?.replace(/^\//, '') || 'probe'}</span>
              </div>
            ))}
          </div>
        </article>

        <article className="ops-cap">
          <header className="ops-cap__head">
            <span className="ops-cap__name">MCP gateway</span>
            <StatusDot status={stateLabel(mcpState ?? (mcp.error ? 'offline' : 'unknown'))} />
          </header>
          {mcp.error && <p className="ops-hint" role="status">{errorText(mcp.error)}</p>}
          {mcp.data && (
            <div className="ops-table">
              <div className="ops-row"><span>Gateway</span><span>{mcp.data.gateway_state}</span></div>
              <div className="ops-row"><span>Configured profile</span><span>{stateLabel(mcp.data.configured_process_profile ?? undefined)}</span></div>
              <div className="ops-row"><span>Configured tool count</span><span>{mcp.data.configured_tool_count ?? 'not reported'}</span></div>
              <div className="ops-row"><span>Live tool count</span><span>{mcp.data.live_tool_count ?? mcp.data.live_tool_count_state}</span></div>
              <div className="ops-row"><span>Connected clients</span><span>{mcp.data.connected_sessions.state}: {mcp.data.connected_sessions.detail}</span></div>
            </div>
          )}
          <p className="ops-hint">Configured endpoints and tools are not proof of authenticated live sessions. Session topology is not observable in the current gateway contract.</p>
        </article>
      </section>

      <section className="ops-cap" aria-label="Durable tasks">
        <header className="ops-cap__head"><span className="ops-cap__name">Durable tasks</span><span>{tasks.data ? `${taskRows.length} returned` : stateLabel(tasks.error ? 'unavailable' : 'unknown')}</span></header>
        {tasks.error && <p className="ops-hint" role="status">{errorText(tasks.error)}</p>}
        {tasks.data && (
          <div className="ops-table">
            <div className="ops-row ops-row--head"><span>Task</span><span>Intent</span><span>State</span><span>Steps</span></div>
            {taskRows.map((task) => (
              <div className="ops-row" key={task.id}>
                <span title={task.id}>{task.id}</span><span>{task.intent}</span><span>{task.state}</span><span>{task.steps.length}</span>
              </div>
            ))}
            {!taskRows.length && <div className="ops-row"><span>No durable tasks returned</span></div>}
          </div>
        )}
        <p className="ops-hint">Task proposals and approvals remain controlled by Core's existing governed task and approval APIs. This first slice is observation-only.</p>
      </section>
    </div>
  );
}
