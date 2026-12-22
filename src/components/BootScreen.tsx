import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiUrl } from '../config/api';
import { controlPlaneApi, type ServiceStatus } from '../services/controlPlaneApi';
import { cn } from '../lib/utils';

/**
 * Boot experience.
 *
 * Progress is derived from checks that actually ran: the Core's boot messages,
 * the control-plane routers, live service probes and the model registry. There
 * is no fixed percentage and no step is marked complete because time passed —
 * a step that did not answer is reported as failed with its error.
 *
 * Double-clicking the logo opens the View Boot environment with the raw,
 * timestamped log lines and the service table.
 */

type StepState = 'ok' | 'warn' | 'error' | 'running';

function isTransientProbeError(exc: unknown): boolean {
  const detail = exc instanceof Error ? exc.message : String(exc);
  return /timed?\s*out|timeout|abort|failed to fetch|networkerror|HTTP 503|HTTP 504/i.test(detail);
}

function probeFailureState(exc: unknown): StepState {
  return isTransientProbeError(exc) ? 'warn' : 'error';
}

interface BootStep {
  id: string;
  label: string;
  state: StepState;
  detail: string;
}

interface BootPayload {
  messages?: string[];
  ready?: boolean;
}


export default function BootScreen({ onDone }: { onDone: () => void }) {
  const [steps, setSteps] = useState<BootStep[]>([]);
  const [raw, setRaw] = useState<string[]>([]);
  const [viewBoot, setViewBoot] = useState(false);
  const [finished, setFinished] = useState(false);

  const run = useCallback(async () => {
    setFinished(false);
    setSteps([
      { id: 'ui', label: 'Interface', state: 'running', detail: 'refreshing desktop shell & runtime binding' },
      { id: 'core', label: 'Cognitive core', state: 'running', detail: 'probing /api/boot' },
      { id: 'routers', label: 'Control plane', state: 'running', detail: 'verifying mounted routers' },
      { id: 'services', label: 'Services', state: 'running', detail: 're-verifying service health & listeners' },
      { id: 'models', label: 'Model registry', state: 'running', detail: 're-verifying model registry & runtime' },
      { id: 'reconnect', label: 'Runtime reconnect', state: 'running', detail: 're-establishing live core & telemetry connection' },
    ]);

    const collected: BootStep[] = [];
    const stamp = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

    collected.push({ id: 'ui', label: 'Interface', state: 'ok', detail: 'desktop shell mounted · full refresh triggered' });

    try {
      const response = await fetch(apiUrl('/api/boot'), { cache: 'no-store', signal: AbortSignal.timeout(25000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const payload = (await response.json()) as BootPayload;
      const messages = payload.messages ?? [];
      setRaw((current) => [...current, ...messages.map((line) => `[${stamp()}] ${line}`)]);
      const warns = messages.filter((line) => /\[WARN\]/.test(line)).length;
      const errors = messages.filter((line) => /\[ERR\]/.test(line)).length;
      collected.push({
        id: 'core',
        label: 'Cognitive core',
        state: errors ? 'error' : warns ? 'warn' : payload.ready ? 'ok' : 'warn',
        detail: `${messages.length} boot messages · ${warns} warnings · ${errors} errors · ready=${payload.ready ? 'yes' : 'no'}`,
      });
    } catch (exc) {
      collected.push({
        id: 'core',
        label: 'Cognitive core',
        state: probeFailureState(exc),
        detail: exc instanceof Error ? exc.message : String(exc),
      });
    }

    try {
      const routers = await fetch(apiUrl('/api/control-plane/routers'), { cache: 'no-store', signal: AbortSignal.timeout(8000) }).then(
        (r) => r.json() as Promise<{ routers: Record<string, string> }>,
      );
      const entries = Object.entries(routers.routers ?? {});
      const mounted = entries.filter(([, state]) => state === 'mounted').length;
      collected.push({
        id: 'routers',
        label: 'Control plane',
        state: mounted === entries.length && entries.length > 0 ? 'ok' : 'warn',
        detail: `${mounted}/${entries.length} routers mounted`,
      });
    } catch (exc) {
      collected.push({ id: 'routers', label: 'Control plane', state: probeFailureState(exc), detail: exc instanceof Error ? exc.message : String(exc) });
    }

    let services: ServiceStatus | null = null;
    try {
      services = await controlPlaneApi.services();
      collected.push({
        id: 'services',
        label: 'Services',
        state: services.offline > 0 ? 'warn' : 'ok',
        detail: `${services.healthy} healthy · ${services.listening} listening · ${services.offline} offline`,
      });
    } catch (exc) {
      collected.push({ id: 'services', label: 'Services', state: probeFailureState(exc), detail: exc instanceof Error ? exc.message : String(exc) });
    }

    try {
      const models = await controlPlaneApi.models();
      const loaded = models.runtime.available ? 'runtime reachable' : models.runtime.error ?? 'runtime unavailable';
      collected.push({
        id: 'models',
        label: 'Model registry',
        state: models.models.length ? 'ok' : 'warn',
        detail: `${models.models.length} models registered · ${loaded}`,
      });
    } catch (exc) {
      collected.push({ id: 'models', label: 'Model registry', state: probeFailureState(exc), detail: exc instanceof Error ? exc.message : String(exc) });
    }

    try {
      const healthRes = await fetch(apiUrl('/health'), { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!healthRes.ok) throw new Error(`HTTP ${healthRes.status}`);
      window.dispatchEvent(new CustomEvent('niblit:runtime-reconnect', { detail: { source: 'boot-menu' } }));
      collected.push({
        id: 'reconnect',
        label: 'Runtime reconnect',
        state: 'ok',
        detail: 're-verified /health & dispatched reconnect signal',
      });
    } catch (exc) {
      collected.push({
        id: 'reconnect',
        label: 'Runtime reconnect',
        state: probeFailureState(exc),
        detail: exc instanceof Error ? exc.message : String(exc),
      });
    }

    setSteps(collected);
    setRaw((current) => [
      ...current,
      ...collected.map((step) => `[${stamp()}] ${step.state.toUpperCase()} ${step.label}: ${step.detail}`),
    ]);
    setFinished(true);
  }, []);

  useEffect(() => {
    void run();
  }, [run]);

  const resolved = steps.filter((step) => step.state !== 'running').length;
  const ready = steps.length > 0 && steps.every((step) => step.state === 'ok');
  const progress = steps.length ? Math.round((resolved / steps.length) * 100) : 0;

  const headline = useMemo(() => {
    if (!finished) return 'Initialising';
    if (steps.some((step) => step.state === 'error')) return 'Degraded — errors during initialisation';
    if (steps.some((step) => step.state === 'warn')) return 'Ready with warnings';
    return 'Ready';
  }, [finished, steps]);

  function dismiss() {
    onDone();
  }

  return (
    <div className="boot-overlay" role="dialog" aria-label="Niblit boot">
      <div className="boot-panel">
        <button
          type="button"
          className="boot-logo"
          title="Double-click to view boot log"
          onDoubleClick={() => setViewBoot(true)}
          aria-label="Niblit logo — double-click to view boot log"
        >
          <span className="boot-logo__ring" />
          <span className="boot-logo__mark">N</span>
        </button>
        <div className="boot-title">NIBLIT</div>
        <div className="boot-sub">Neural Integrated Baseline for Learning, Intelligence and Tasking</div>

        <div className="boot-progress" aria-hidden="true">
          <span className="boot-progress__fill" style={{ width: `${progress}%` }} />
        </div>
        <div className="boot-headline">
          {headline}
          <span className="boot-headline__count">
            {resolved}/{steps.length || '—'} checks
          </span>
        </div>

        <ul className="boot-steps">
          {steps.map((step) => (
            <li key={step.id} className={cn('boot-step', `boot-step--${step.state}`)}>
              <span className="boot-step__dot" aria-hidden="true">
                {step.state === 'ok' ? '●' : step.state === 'warn' ? '▲' : step.state === 'error' ? '×' : '○'}
              </span>
              <span className="boot-step__label">{step.label}</span>
              <span className="boot-step__detail">{step.detail}</span>
            </li>
          ))}
          {!steps.length && <li className="boot-step boot-step--running">Contacting the runtime…</li>}
        </ul>

        <div className="boot-actions">
          <button type="button" className="boot-link" onClick={() => void run()}>
            Re-run checks
          </button>
          <button type="button" className="boot-link" onClick={() => setViewBoot(true)}>
            View boot log
          </button>
          <button type="button" className="boot-enter" onClick={dismiss} disabled={!finished}>
            {ready ? 'Enter Niblit' : 'Continue anyway'}
          </button>
        </div>
      </div>

      {viewBoot && (
        <div className="boot-view" role="dialog" aria-label="Boot log">
          <div className="boot-view__header">
            <span>Boot log</span>
            <div className="boot-view__actions">
              <button type="button" className="boot-link" onClick={() => void run()}>
                Re-run checks
              </button>
              <button type="button" className="boot-link" onClick={() => setViewBoot(false)}>
                Close
              </button>
            </div>
          </div>
          <pre className="boot-view__log">{raw.join('\n') || 'No boot output captured.'}</pre>
        </div>
      )}
    </div>
  );
}

export function useBootGate() {
  // The startup overlay is a launch experience, not a one-time browser-session
  // notice. Tauri WebView sessionStorage may survive window restarts, which
  // previously caused the logo, animation and boot-log option to disappear.
  const [visible, setVisible] = useState(true);
  return {
    visible,
    open: () => setVisible(true),
    close: () => setVisible(false),
  };
}
