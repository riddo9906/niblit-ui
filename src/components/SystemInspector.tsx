import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiUrl } from '../config/api';
import { cn } from '../lib/utils';
import { StatusDot, statusKind } from './ui/StatusDot';
import { useRuntimeStore } from '../state/runtimeStore';

/**
 * Niblit System Inspector.
 *
 * Evolves the R21 right-hand panel: every value is fetched from a live Core
 * contract, and an unavailable service shows its observed reason. No value is
 * hardcoded, and nothing here performs an action.
 */

type Section = 'system' | 'activity' | 'memory' | 'tasks' | 'models';

const TABS: Array<{ id: Section; label: string }> = [
  { id: 'system', label: 'System' },
  { id: 'activity', label: 'Activity' },
  { id: 'memory', label: 'Memory' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'models', label: 'Models' },
];

function useEndpoint<T>(path: string, intervalMs = 15_000) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState('');
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(apiUrl(path), { signal });
      const payload = await response.json().catch(() => null);
      if (!response.ok) throw new Error(payload?.detail?.detail || payload?.detail || payload?.error || `HTTP ${response.status}`);
      if (!signal?.aborted) { setData(payload as T); setError(''); setCheckedAt(new Date()); }
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Request failed');
    }
  }, [path]);
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const timer = window.setInterval(() => void load(controller.signal), intervalMs);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [load, intervalMs]);
  return { data, error, checkedAt, reload: () => load() };
}

function Row({ label, value, tone }: { label: string; value: React.ReactNode; tone?: 'ok' | 'warn' | 'bad' }) {
  return (
    <div className="insp-row">
      <span className="insp-row__label">{label}</span>
      <span className={cn('insp-row__value', tone && `insp-row__value--${tone}`)}>{value}</span>
    </div>
  );
}

function Block({ title, children, error }: { title: string; children: React.ReactNode; error?: string }) {
  return (
    <section className="insp-block">
      <h3>{title}</h3>
      {error && <p className="insp-error" role="alert">{error}</p>}
      {children}
    </section>
  );
}

interface Capabilities {
  capabilities: Array<{ capability_id: string; available?: boolean; health: string; detail: string }>;
  available: number;
  enabled: number;
  unavailable: string[];
}

interface InternetCapabilities {
  providers: Array<{ provider: string; available: boolean; reason?: string }>;
  cloud: { available?: boolean; reason?: string; model?: string | null };
  lean: { configured?: boolean; base_url?: string };
}

interface TraceList {
  traces: Array<{ trace_id?: string; id?: string; span_count?: number; services?: string[]; started_at?: string; status?: string }>;
  total?: number;
}

interface LlmProviders {
  active: string | null;
  providers: Array<{ provider: string; available: boolean; reason?: string | null; model?: string | null }>;
  available: number;
  total: number;
  error?: string;
}

function SystemSection() {
  const capabilities = useEndpoint<Capabilities>('/control/capabilities');
  const llm = useEndpoint<LlmProviders>('/control/providers');
  const internet = useEndpoint<InternetCapabilities>('/internet/capabilities');
  const desktop = useEndpoint<{ available: boolean; workspace: { root: string | null }; tool_count: number }>('/desktop-commander/status');
  const { layerStatus } = useRuntimeStore();
  const cloud = internet.data?.cloud;
  const lean = internet.data?.lean;
  return (
    <>
      <Block title="Pillars">
        <Row label="Core" value={layerStatus.cognitive} tone={statusKind(layerStatus.cognitive) === 'ok' ? 'ok' : 'warn'} />
        <Row label="Cloud" value={cloud ? (cloud.available ? `available${cloud.model ? ` · ${cloud.model}` : ''}` : cloud.reason || 'unavailable') : 'probing…'}
             tone={cloud?.available ? 'ok' : cloud ? 'bad' : undefined} />
        <Row label="Lean" value={lean ? (lean.configured ? `configured · ${lean.base_url || ''}` : 'not configured') : 'probing…'}
             tone={lean?.configured ? 'ok' : lean ? 'bad' : undefined} />
        <Row label="Desktop host" value={layerStatus.inference} tone={statusKind(layerStatus.inference) === 'ok' ? 'ok' : 'warn'} />
      </Block>
      <Block title="Capabilities" error={capabilities.error}>
        {capabilities.data && (
          <>
            <Row label="Available" value={capabilities.data.available} tone="ok" />
            <Row label="Enabled" value={capabilities.data.enabled} />
            <Row label="Unavailable" value={capabilities.data.unavailable.length > 0 ? capabilities.data.unavailable.join(', ') : 'none'} tone={capabilities.data.unavailable.length ? 'warn' : 'ok'} />
            <ul className="insp-list">
              {capabilities.data.capabilities.slice(0, 8).map((capability) => (
                <li key={capability.capability_id}>
                  <span className={cn('insp-dot', capability.available ? 'insp-dot--ok' : 'insp-dot--bad')} />
                  <code>{capability.capability_id}</code>
                  <span className="insp-list__detail">{capability.available ? capability.health : capability.detail}</span>
                </li>
              ))}
            </ul>
          </>
        )}
      </Block>
      <Block title="LLM providers" error={llm.data?.error ?? llm.error}>
        <Row label="Active" value={llm.data?.active ?? 'not reported'} />
        <Row label="Available" value={llm.data ? `${llm.data.available}/${llm.data.total}` : 'probing…'}
             tone={llm.data ? (llm.data.available > 0 ? 'ok' : 'warn') : undefined} />
        <ul className="insp-list">
          {(llm.data?.providers ?? []).map((provider) => (
            <li key={provider.provider}>
              <span className={cn('insp-dot', provider.available ? 'insp-dot--ok' : 'insp-dot--bad')} />
              <code>{provider.provider}</code>
              <span className="insp-list__detail">
                {provider.available ? `available${provider.model ? ` · ${provider.model}` : ''}` : provider.reason || 'unavailable'}
              </span>
            </li>
          ))}
        </ul>
      </Block>
      <Block title="Research providers" error={internet.error}>
        <ul className="insp-list">
          {(internet.data?.providers ?? []).map((provider) => (
            <li key={provider.provider}>
              <span className={cn('insp-dot', provider.available ? 'insp-dot--ok' : 'insp-dot--bad')} />
              <code>{provider.provider}</code>
              <span className="insp-list__detail">{provider.available ? 'available' : provider.reason || 'unavailable'}</span>
            </li>
          ))}
        </ul>
      </Block>
      <Block title="Desktop Commander" error={desktop.error}>
        {desktop.data && (
          <>
            <Row label="Gateway" value={desktop.data.available ? 'available' : 'unavailable'} tone={desktop.data.available ? 'ok' : 'bad'} />
            <Row label="Tools" value={desktop.data.tool_count} />
            <Row label="Write root" value={<code className="insp-path">{desktop.data.workspace.root || 'unresolved'}</code>} />
            <Link className="insp-link" to="/desktop">Open Desktop Commander →</Link>
          </>
        )}
      </Block>
    </>
  );
}

function ActivitySection() {
  const { events } = useRuntimeStore();
  const traces = useEndpoint<TraceList>('/telemetry/traces?limit=8');
  return (
    <>
      <Block title="Cross-pillar traces" error={traces.error}>
        <ul className="insp-list">
          {(traces.data?.traces ?? []).slice(0, 8).map((trace) => {
            const id = trace.trace_id || trace.id || '';
            return (
              <li key={id}>
                <Link to={`/activity?trace=${encodeURIComponent(id)}`} className="insp-trace">
                  <code>{id.slice(0, 16)}</code>
                  <span className="insp-list__detail">
                    {trace.span_count ?? '?'} spans · {(trace.services ?? []).join(', ') || 'service unreported'}
                  </span>
                </Link>
              </li>
            );
          })}
          {traces.data && (traces.data.traces ?? []).length === 0 && <li className="muted">No traces recorded yet.</li>}
        </ul>
      </Block>
      <Block title="Runtime events">
        <ul className="insp-list">
          {events.slice(0, 10).map((event) => (
            <li key={event.id}>
              <span className="insp-list__detail">{event.type}</span>
              <span className="insp-list__time">{new Date(event.timestamp).toLocaleTimeString()}</span>
            </li>
          ))}
          {events.length === 0 && <li className="muted">No events since this window opened.</li>}
        </ul>
      </Block>
    </>
  );
}

function MemorySection() {
  const capabilities = useEndpoint<Record<string, unknown>>('/memory/capabilities');
  const contradictions = useEndpoint<{ contradictions?: unknown[] }>('/memory/contradictions?status=open');
  const events = useEndpoint<{ events?: unknown[] }>('/memory/events?limit=6');
  return (
    <>
      <Block title="Memory engine" error={capabilities.error}>
        {capabilities.data && (
          <pre className="insp-raw">{JSON.stringify(capabilities.data, null, 2).slice(0, 1400)}</pre>
        )}
      </Block>
      <Block title="Contradictions requiring attention" error={contradictions.error}>
        <Row label="Open" value={Array.isArray(contradictions.data?.contradictions) ? contradictions.data!.contradictions!.length : '—'} />
      </Block>
      <Block title="Recent admissions" error={events.error}>
        <Row label="Events" value={Array.isArray(events.data?.events) ? events.data!.events!.length : '—'} />
        <Link className="insp-link" to="/memory">Open Memory workspace →</Link>
      </Block>
    </>
  );
}

function TasksSection() {
  const tasks = useEndpoint<{
    contract?: string;
    tasks?: Array<{
      id: string;
      intent: string;
      state: string;
      steps: Array<{ idx: number; capability: string; workspace_id: string; status: string; approved: boolean; approval_consumed: boolean }>;
    }>;
  }>('/api/tasks?limit=10');
  return (
    <Block title="Governed agent tasks" error={tasks.error}>
      <ul className="insp-list">
        {(tasks.data?.tasks ?? []).map((task) => (
          <li key={task.id}>
            <span className={cn('insp-dot', ['COMPLETED'].includes(task.state) ? 'insp-dot--ok' : ['FAILED', 'CANCELLED'].includes(task.state) ? 'insp-dot--bad' : 'insp-dot--warn')} />
            <code>{task.id}</code>
            <span className="insp-list__detail">{task.state} · {task.steps.length} step(s)</span>
            <span className="insp-list__detail">{task.steps.map((step) => `#${step.idx} ${step.capability}: ${step.status}${step.approved ? (step.approval_consumed ? ' (grant consumed)' : ' (approved; grant pending)') : ''}`).join(' · ')}</span>
          </li>
        ))}
        {tasks.data && (tasks.data.tasks ?? []).length === 0 && <li className="muted">No durable agent tasks recorded.</li>}
      </ul>
    </Block>
  );
}

function ModelsSection() {
  const models = useEndpoint<{ models: Array<{ model_id: string; enabled: boolean; loaded: boolean; exists: boolean; last_error?: string | null; quantisation?: string | null; size_human?: string }>; runtime: { available: boolean; error?: string } }>('/control/models');
  const core = useEndpoint<{ runtime?: {
    active_provider?: string;
    local_model_manager?: { active_model?: string | null; active_model_state?: string | null };
    inference_route?: { backend_url?: string | null; cloud_runtime?: { status?: string; default_model?: string | null; reason?: string } };
  } }>('/api/status');
  return (
    <Block title="Model inventory and routed identity" error={models.error || core.error}>
      {core.data?.runtime && (
        <>
          <Row label="Core provider" value={core.data.runtime.active_provider || 'unknown'} />
          <Row label="Local model manager" value={core.data.runtime.local_model_manager?.active_model || 'not reported'} />
          <Row label="Inference backend" value={core.data.runtime.inference_route?.backend_url || 'not configured'} />
          <Row label="Cloud runtime" value={core.data.runtime.inference_route?.cloud_runtime?.status || 'not reported'} />
          <Row label="Cloud default model" value={core.data.runtime.inference_route?.cloud_runtime?.default_model || core.data.runtime.inference_route?.cloud_runtime?.reason || 'not reported'} />
        </>
      )}
      {models.data && (
        <>
          <Row label="Runtime" value={models.data.runtime.available ? 'available' : models.data.runtime.error || 'unavailable'}
               tone={models.data.runtime.available ? 'ok' : 'bad'} />
          <ul className="insp-list">
            {models.data.models.map((model) => (
              <li key={model.model_id}>
                <span className={cn('insp-dot', model.loaded ? 'insp-dot--ok' : model.exists ? 'insp-dot--warn' : 'insp-dot--bad')} />
                <code>{model.model_id}</code>
                <span className="insp-list__detail">
                  {model.loaded ? 'loaded' : model.enabled ? (model.exists ? 'available, not loaded' : 'file missing') : 'disabled'}
                  {model.quantisation ? ` · ${model.quantisation}` : ''}
                  {model.size_human ? ` · ${model.size_human}` : ''}
                </span>
              </li>
            ))}
          </ul>
          <Link className="insp-link" to="/models">Open model inventory →</Link>
        </>
      )}
    </Block>
  );
}

export default function SystemInspector({ initialTab = 'system' }: { initialTab?: Section }) {
  const [tab, setTab] = useState<Section>(initialTab);
  const { layerStatus } = useRuntimeStore();
  return (
    <div className="inspector">
      <div className="inspector__tabs" role="tablist">
        {TABS.map((entry) => (
          <button
            key={entry.id}
            role="tab"
            aria-selected={tab === entry.id}
            className={cn('inspector__tab', tab === entry.id && 'inspector__tab--active')}
            onClick={() => setTab(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      <div className="inspector__body">
        {tab === 'system' && <SystemSection />}
        {tab === 'activity' && <ActivitySection />}
        {tab === 'memory' && <MemorySection />}
        {tab === 'tasks' && <TasksSection />}
        {tab === 'models' && <ModelsSection />}
      </div>
      <footer className="inspector__foot">
        <StatusDot status={layerStatus.cognitive} />
        Live Core contracts · refreshed every 15 s
      </footer>
    </div>
  );
}
