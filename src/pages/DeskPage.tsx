import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { apiUrl, cloudUrl, CLOUD_BASE_URL_CONFIGURED } from '../config/api';
import { cn } from '../lib/utils';
import { useResource } from '../lib/useResource';
import { capabilitiesApi } from '../services/capabilitiesApi';
import { controlPlaneApi } from '../services/controlPlaneApi';
import { fetchRuntimeDoctor } from '../services/doctorApi';
import { mcpControlApi } from '../services/mcpControlApi';
import { type Tone, toneFor } from '../config/tone';

/**
 * Control desk — one read-only view over the contracts Core already owns:
 * runtime doctor, service/capability inventory, approvals, memory, models,
 * provider availability and MCP endpoint posture. Nothing here invents state;
 * every card shows the backend's own value or its observed error.
 */

async function fetchJson<T>(path: string): Promise<T> {
  const response = await fetch(apiUrl(path), { signal: AbortSignal.timeout(8000) });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try { payload = JSON.parse(text); } catch { payload = text; }
  }
  if (!response.ok) {
    const record = payload as Record<string, unknown> | null;
    const detail = record?.detail ?? record?.error ?? `HTTP ${response.status}`;
    throw new Error(typeof detail === 'string' ? detail : JSON.stringify(detail));
  }
  return payload as T;
}

interface CloudHealth {
  state: 'checking' | 'ready' | 'degraded' | 'unreachable' | 'unconfigured';
  detail: string;
}

function useCloudHealth(intervalMs = 30_000): CloudHealth {
  const [health, setHealth] = useState<CloudHealth>(CLOUD_BASE_URL_CONFIGURED
    ? { state: 'checking', detail: 'Probing cloud inference…' }
    : { state: 'unconfigured', detail: 'NIBLIT_CLOUD_URL is not configured; no probe was attempted.' });
  useEffect(() => {
    if (!CLOUD_BASE_URL_CONFIGURED) return undefined;
    let cancelled = false;
    const probe = async () => {
      // Prefer Core's authoritative service state: Core owns the probe and
      // knows whether Cloud is ready, degraded or merely slow to answer.
      try {
        const core = await fetch(apiUrl('/control/services'), {
          signal: AbortSignal.timeout(8000),
        });
        if (core.ok) {
          const payload = await core.json() as {
            services?: Array<{ service_id?: string; kind?: string; state?: string; detail?: string }>;
          };
          const cloud = (payload.services ?? []).find(
            (item) => item.service_id === 'cloud' || item.kind === 'inference',
          );
          if (cancelled) return;
          if (cloud?.state === 'ready') {
            setHealth({ state: 'ready', detail: cloud.detail ?? 'ready' });
            return;
          }
          if (cloud?.state === 'degraded') {
            setHealth({ state: 'degraded', detail: cloud.detail ?? 'degraded' });
            return;
          }
        }
      } catch {
        // Core itself may be busy; fall through to the direct probe.
      }
      try {
        const response = await fetch(cloudUrl('/health'), { signal: AbortSignal.timeout(6000) });
        const payload = await response.json().catch(() => null);
        if (cancelled) return;
        if (!response.ok) {
          setHealth({ state: 'degraded', detail: `HTTP ${response.status}` });
          return;
        }
        const status = payload && typeof payload === 'object'
          ? String((payload as Record<string, unknown>).status ?? 'reported')
          : 'reported';
        setHealth({ state: 'ready', detail: status });
      } catch (exc) {
        if (cancelled) return;
        const message = exc instanceof Error ? exc.message : String(exc);
        const slow = exc instanceof DOMException && (exc.name === 'TimeoutError' || exc.name === 'AbortError');
        setHealth(slow
          ? { state: 'degraded', detail: 'Health probe timed out; Cloud may still be busy.' }
          : { state: 'unreachable', detail: message });
      }
    };
    void probe();
    const timer = window.setInterval(() => void probe(), intervalMs);
    return () => { cancelled = true; window.clearInterval(timer); };
  }, [intervalMs]);
  return health;
}

function Card({
  label, value, detail, tone, to, linkLabel, children,
}: {
  label: string;
  value: string;
  detail?: string;
  tone?: Tone;
  to?: string;
  linkLabel?: string;
  children?: React.ReactNode;
}) {
  return (
    <article className="ops-cap">
      <header className="ops-cap__head">
        <span className="ops-cap__name">{label}</span>
        <span className={cn('ops-status', `ops-status--${(tone ?? 'muted') === 'ok' ? 'implemented' : 'missing'}`)}>
          {tone ?? 'muted'}
        </span>
      </header>
      <p className="ops-cap__contract">{value}</p>
      {detail && <p className="ops-hint">{detail}</p>}
      {children}
      {to && <Link className="insp-link" to={to}>{linkLabel ?? 'Open'} →</Link>}
    </article>
  );
}

export default function DeskPage() {
  const overview = useResource(() => controlPlaneApi.overview(), { intervalMs: 20_000 });
  const doctor = useResource(() => fetchRuntimeDoctor(), { intervalMs: 60_000 });
  const providers = useResource(() => controlPlaneApi.providers(), { intervalMs: 30_000 });
  const architecture = useResource(() => controlPlaneApi.architecture(), { intervalMs: 120_000 });
  const models = useResource(() => controlPlaneApi.models(), { intervalMs: 30_000 });
  const registry = useResource(() => capabilitiesApi.registry(), { intervalMs: 60_000 });
  const approvals = useResource(() => mcpControlApi.taskApprovals(), { intervalMs: 20_000 });
  const tasks = useResource(() => mcpControlApi.tasks(), { intervalMs: 30_000 });
  const desktopApprovals = useResource(() => mcpControlApi.desktopApprovals(), { intervalMs: 30_000 });
  const mcp = useResource(() => mcpControlApi.status(), { intervalMs: 30_000 });
  const memory = useResource(() => fetchJson<{ facts?: unknown[] }>('/memory'), { intervalMs: 60_000 });
  const cloud = useCloudHealth();
  const [receipt, setReceipt] = useState<{ modelId: string; ok: boolean; text: string } | null>(null);
  const [verifying, setVerifying] = useState<string | null>(null);
  const reloadModels = models.reload;

  const verify = useCallback(async (modelId: string) => {
    setVerifying(modelId);
    setReceipt(null);
    try {
      const result = await controlPlaneApi.modelAction(modelId, 'verify');
      const digest = typeof result.sha256 === 'string' ? result.sha256 : null;
      setReceipt({ modelId, ok: true, text: digest ? `sha256 ${digest.slice(0, 16)}…` : 'verify receipt recorded' });
      reloadModels();
    } catch (exc) {
      setReceipt({ modelId, ok: false, text: exc instanceof Error ? exc.message : String(exc) });
    } finally {
      setVerifying(null);
    }
  }, [reloadModels]);

  const services = overview.data?.services;
  const capabilities = overview.data?.capabilities;
  const missingModels = overview.data?.models.missing_files ?? [];
  const pendingApprovals = (approvals.data?.items.length ?? 0) + (desktopApprovals.data?.items.length ?? 0);
  const doctorStatus = doctor.data?.status;
  const failureCount = doctor.data?.failures.length ?? 0;
  const providerList = providers.data?.providers ?? [];
  const taskStates = (tasks.data?.tasks ?? []).reduce<Record<string, number>>((counts, task) => {
    counts[task.state] = (counts[task.state] ?? 0) + 1;
    return counts;
  }, {});
  const loadedModels = (models.data?.models ?? []).filter((model) => model.loaded);
  const posture = mcp.data?.endpoint_posture;
  const verification = architecture.data?.last_verification;
  const layerCount = Object.keys(architecture.data?.layers ?? {}).length;
  const verifiedNodes = Object.values(verification?.counts ?? {}).reduce((total, count) => total + count, 0);
  const auditEntries = [...(overview.data?.audit ?? [])].sort((left, right) => right.seq - left.seq);
  const latestAudit = auditEntries[0];

  return (
    <div className="ops-page">
      <header className="ops-header">
        <div>
          <h1 className="ops-title">Control desk</h1>
          <p className="ops-sub">
            Live readiness across health, capabilities, approvals, memory, models and providers.
            Every value is read from Core (or Cloud) and keeps its own observed error.
          </p>
        </div>
        <button type="button" className="ops-btn" onClick={() => { doctor.reload(); overview.reload(); providers.reload(); }}>
          Refresh readiness
        </button>
      </header>

      <section className="ops-caps" aria-label="Readiness summary">
        <Card
          label="Runtime doctor"
          value={doctorStatus ?? (doctor.loading ? 'Checking…' : 'Not reported')}
          tone={toneFor(doctorStatus)}
          detail={doctor.error ?? (doctor.data
            ? `${doctor.data.dependencies.length} dependencies · ${failureCount} failure(s)`
            : 'Waiting for the Core doctor contract')}
          to="/architecture"
          linkLabel="Architecture evidence"
        />
        <Card
          label="Architecture verification"
          value={verification ? (verification.verified ? 'Verified' : 'Not verified') : 'Not reported'}
          tone={toneFor(verification ? (verification.verified ? 'verified' : 'pending') : 'pending')}
          detail={architecture.error ?? (verification
            ? verification.verified
              ? `${layerCount} layer(s) · ${verifiedNodes} node(s)${verification.verified_at ? ` · ${verification.verified_at}` : ''}`
              : `${layerCount} layer(s) · verification not run yet — run it from the architecture page`
            : 'Waiting for the architecture contract')}
          to="/architecture"
          linkLabel="Architecture page"
        />
        <Card
          label="Core services"
          value={services ? `${services.healthy}/${services.services.length} healthy` : 'Not reported'}
          tone={toneFor(services && services.healthy > 0 ? 'ready' : 'unavailable')}
          detail={services
            ? `${services.listening} listening · ${services.offline} offline`
            : overview.error ?? 'Waiting for the service inventory'}
        />
        <Card
          label="Capabilities & skills"
          value={capabilities ? `${capabilities.available} available · ${capabilities.enabled} enabled` : 'Not reported'}
          tone={toneFor(capabilities && capabilities.available > 0 ? 'ready' : 'degraded')}
          detail={registry.data
            ? `${registry.data.counts.skills} skill pack(s) registered · ${registry.data.counts.tools} tool(s)`
            : registry.error ?? 'Waiting for the capability registry'}
          to="/capabilities"
          linkLabel="Capabilities"
        />
        <Card
          label="Pending approvals"
          value={`${pendingApprovals}`}
          tone={pendingApprovals > 0 ? 'warn' : 'ok'}
          detail={approvals.error ?? desktopApprovals.error
            ?? `${approvals.data?.items.length ?? 0} task step(s) · ${desktopApprovals.data?.items.length ?? 0} Core mutation approval(s)`}
          to="/control"
          linkLabel="Approval queues"
        />
        <Card
          label="Audit trail"
          value={`${auditEntries.length} entr${auditEntries.length === 1 ? 'y' : 'ies'} reported`}
          tone={overview.error ? 'bad' : auditEntries.length > 0 ? 'ok' : 'muted'}
          detail={overview.error ?? (latestAudit
            ? `latest: ${latestAudit.actor} · ${latestAudit.action} · ${latestAudit.outcome}`
            : 'No audit entries reported by Core.')}
          to="/control"
          linkLabel="Control plane audit"
        />
        <Card
          label="Bounded tasks"
          value={`${tasks.data?.tasks.length ?? 0} reported`}
          tone={tasks.error ? 'bad' : (tasks.data?.tasks.length ?? 0) > 0 ? 'warn' : 'ok'}
          detail={tasks.error ?? (Object.keys(taskStates).length > 0
            ? Object.entries(taskStates).map(([state, count]) => `${count} ${state}`).join(' · ')
            : 'No task records reported by Core.')}
          to="/control"
          linkLabel="Task control"
        />
        <Card
          label="Canonical memory"
          value={memory.data ? `${memory.data.facts?.length ?? 0} fact(s) reported` : 'Not reported'}
          tone={toneFor(memory.error ? 'unavailable' : memory.data ? 'reported' : 'pending')}
          detail={memory.error ?? 'Core remains the memory authority; vectors are derivatives.'}
          to="/memory"
          linkLabel="Memory workspace"
        />
        <Card
          label="Cloud inference"
          value={cloud.state === 'checking' ? 'Probing…' : cloud.state === 'ready' ? `Reachable · ${cloud.detail}` : cloud.state === 'degraded' ? `Degraded · ${cloud.detail}` : cloud.state === 'unconfigured' ? 'Not configured' : 'Unreachable'}
          tone={toneFor(cloud.state === 'ready' ? 'ready' : cloud.state === 'degraded' ? 'degraded' : cloud.state === 'checking' ? 'pending' : cloud.state === 'unconfigured' ? 'not configured' : 'unreachable')}
          detail={cloud.state === 'ready'
            ? 'Health endpoint answered. Model readiness still comes from the inventory below.'
            : cloud.state === 'degraded'
              ? 'Core or the direct probe reported a slow or degraded health answer; the service is not assumed unreachable.'
              : cloud.state === 'unconfigured'
                ? cloud.detail
                : `${cloud.detail} — reported as unreachable rather than assumed healthy.`}
        />
      </section>

      <h2>Provider readiness</h2>
      {providers.error && <p className="ops-feedback ops-feedback--error" role="alert">{providers.error}</p>}
      {providers.data?.error && <p className="ops-feedback ops-feedback--error" role="alert">{providers.data.error}</p>}
      {providers.data && (
        <div className="ops-table">
          <div className="ops-row ops-row--head"><span>Provider</span><span>State</span><span>Model</span><span>Reason</span></div>
          {providerList.map((provider) => (
            <div className="ops-row" key={provider.provider}>
              <span className="ops-row__strong">{provider.provider}</span>
              <span>{provider.available ? 'available' : 'unavailable'}</span>
              <span>{provider.model ?? '—'}</span>
              <span>{provider.available ? '—' : provider.reason ?? 'unavailable'}</span>
            </div>
          ))}
          <p className="ops-hint">
            Active provider: {providers.data.active ?? 'not reported'} · probed {providers.data.probed_at}
          </p>
        </div>
      )}

      <h2>Model inventory &amp; GGUF verification</h2>
      <p className="ops-hint">
        Identity is the file on disk. Verification reads the model and records a SHA-256 receipt;
        it does not load, unload or alter a model file. Missing files: {missingModels.length > 0 ? missingModels.join(', ') : 'none'}.
      </p>
      {receipt && (
        <p className={cn('ops-feedback', receipt.ok ? 'ops-feedback--ok' : 'ops-feedback--error')} role="status">
          {receipt.modelId}: {receipt.text}
        </p>
      )}
      <div className="ops-table">
        <div className="ops-row ops-row--head"><span>Model</span><span>State</span><span>Size</span><span>SHA-256</span><span>Action</span></div>
        {(models.data?.models ?? []).map((model) => (
          <div className="ops-row" key={model.model_id}>
            <span className="ops-row__strong">{model.display_name || model.model_id}</span>
            <span>{model.loaded ? 'loaded' : model.enabled ? (model.exists ? 'available, not loaded' : 'file missing') : 'disabled'}</span>
            <span>{model.size_human}</span>
            <span>{model.sha256 ? `${model.sha256.slice(0, 16)}…` : 'not computed'}</span>
            <span>
              <button
                type="button"
                className="ops-btn ops-btn--small"
                disabled={verifying === model.model_id || !model.exists}
                onClick={() => void verify(model.model_id)}
              >
                {verifying === model.model_id ? 'Verifying…' : 'Verify'}
              </button>
            </span>
          </div>
        ))}
      </div>
      <p className="ops-hint">{loadedModels.length} model(s) reported loaded by the runtime inventory.</p>

      <h2>MCP endpoint posture</h2>
      {mcp.error && <p className="ops-feedback ops-feedback--error" role="alert">{mcp.error}</p>}
      {posture ? (
        <>
          <p className="ops-hint">
            Declared: {posture.counts.loopback ?? 0} loopback · {posture.counts.tunnel ?? 0} tunnel · {posture.counts.remote ?? 0} remote ·
            {' '}loopback gateway {posture.gateway_probe.reachable ? 'reachable' : 'not reachable'} ({posture.gateway_probe.url})
          </p>
          <div className="ops-table">
            <div className="ops-row ops-row--head"><span>Server</span><span>Source</span><span>Kind</span><span>Host</span><span>Path</span></div>
            {posture.declared.map((endpoint) => (
              <div className="ops-row" key={`${endpoint.source}:${endpoint.server_id}`}>
                <span className="ops-row__strong">{endpoint.server_id}</span>
                <span>{endpoint.source}</span>
                <span>{endpoint.kind}</span>
                <span>{endpoint.host ?? '—'}</span>
                <span>{endpoint.path}</span>
              </div>
            ))}
          </div>
          {posture.mismatch_flags.length > 0 && (
            <p className="ops-feedback ops-feedback--error" role="status">
              Endpoint warnings: {posture.mismatch_flags.join(', ')}
            </p>
          )}
          <p className="ops-hint">
            A tunnel-declared endpoint is a remote posture; the loopback probe is the only one this desk can observe directly.
          </p>
        </>
      ) : <p className="ops-hint">{mcp.loading ? 'Reading declared endpoints…' : 'No endpoint posture reported.'}</p>}

      <footer className="arch-footnote">
        <strong>Interpretation rule:</strong> documented, configured and observed are separate evidence classes.
        A card marked unreachable means the probe failed; it does not mean the subsystem is absent.
      </footer>
    </div>
  );
}
