import { useCallback, useEffect, useState } from 'react';
import { apiUrl } from '../config/api';
import { usePreferences } from '../lib/preferences';

interface ObservationRow {
  observation_id: string;
  data_type: string;
  classification: string;
  observed_at_iso?: string;
  age_seconds?: number;
  request_id?: string;
  audit_id?: string;
  verification?: string;
}

interface DesktopCommanderStatus {
  state: string;
  available?: boolean;
  authenticated?: boolean;
  reachable?: boolean;
  data_state?: string;
  error?: string;
  checked_at_iso?: string;
  commander_version?: string | null;
  service_version?: string | null;
  identity?: {
    client_id?: string; display_name?: string; profile?: string;
    max_level?: number; effective_level?: number; auth_kind?: string;
  } | null;
  permission_profile?: {
    profile?: string; action_count?: number; allowed_actions?: string[];
  };
  configuration?: { base_url?: string; token_configured?: boolean; token_path?: string; stale_after_seconds?: number };
  last_successful_observation?: { at_iso?: string; counts?: Record<string, number> } | null;
  counts?: Record<string, number> | null;
  counts_age_seconds?: number | null;
  counts_stale?: boolean;
  recent_failures?: Array<{ action?: string; state?: string; error_code?: string; message?: string; request_id?: string }>;
  audit_reference?: { total?: number; checked?: number; chain_ok?: boolean; scoped_to?: string } | null;
}

function freshnessLabel(status: DesktopCommanderStatus | null): { label: string; kind: string } {
  if (!status) return { label: 'Checking…', kind: 'pending' };
  if (status.state === 'misconfigured') return { label: 'Misconfigured', kind: 'invalid' };
  if (!status.available) {
    if (status.state === 'unauthorized') return { label: 'Unauthorized', kind: 'invalid' };
    if (status.state === 'denied') return { label: 'Permission denied', kind: 'invalid' };
    return { label: status.state === 'unavailable' ? 'Unavailable' : status.state.replace(/_/g, ' '), kind: 'invalid' };
  }
  if (status.counts_stale) return { label: 'Stale observation', kind: 'stale' };
  if (status.data_state === 'not_observed') return { label: 'Connected — not observed', kind: 'pending' };
  return { label: 'Live', kind: 'live' };
}

function Value({ label, value }: { label: string; value: unknown }) {
  return (
    <article>
      <h3>{label}</h3>
      {value === null || value === undefined || value === ''
        ? <span className="muted">Not reported</span>
        : <span>{String(value)}</span>}
    </article>
  );
}

export default function DesktopCommanderPanel() {
  const prefs = usePreferences();
  const [status, setStatus] = useState<DesktopCommanderStatus | null>(null);
  const [history, setHistory] = useState<ObservationRow[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [paused, setPaused] = useState(false);
  const [capture, setCapture] = useState<Record<string, unknown> | null>(null);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(apiUrl('/api/desktop-commander/status'), { signal });
      const payload = (await response.json()) as DesktopCommanderStatus & { error?: string };
      if (!response.ok) throw new Error(payload.error || `Core returned ${response.status}`);
      if (signal?.aborted) return;
      setStatus(payload);
      setError(payload.state === 'misconfigured' ? String(payload.error || '') : '');
    } catch (e) {
      if (!signal?.aborted) setError(e instanceof Error ? e.message : 'Core did not respond');
    }
  }, []);

  const refreshHistory = useCallback(async (signal?: AbortSignal) => {
    try {
      const response = await fetch(apiUrl('/api/desktop-commander/history?limit=12'), { signal });
      if (!response.ok) return;
      const payload = (await response.json()) as { observations?: ObservationRow[] };
      if (!signal?.aborted) setHistory(Array.isArray(payload.observations) ? payload.observations : []);
    } catch {
      /* history is supplementary; the status panel reports availability */
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    void refreshHistory(controller.signal);
    const timer = prefs.liveUpdates && !paused
      ? window.setInterval(() => { void refresh(controller.signal); void refreshHistory(controller.signal); },
        Math.max(5, prefs.refreshSeconds) * 1000)
      : null;
    return () => { controller.abort(); if (timer) clearInterval(timer); };
  }, [refresh, refreshHistory, paused, prefs.liveUpdates, prefs.refreshSeconds]);

  const observeNow = async () => {
    setBusy(true);
    try {
      const response = await fetch(apiUrl('/api/desktop-commander/observe'));
      const payload = (await response.json()) as { state?: string; error?: string };
      if (!response.ok || payload.state === 'invalid') {
        setError(payload.error || 'Observation failed');
      } else {
        setError('');
      }
      await refresh();
      await refreshHistory();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Observation failed');
    } finally {
      setBusy(false);
    }
  };

  const captureNow = async () => {
    setBusy(true);
    try {
      const response = await fetch(apiUrl('/api/desktop-commander/capture?monitor=0'), { method: 'POST' });
      const payload = (await response.json()) as Record<string, unknown>;
      setCapture(payload);
      await refresh();
      await refreshHistory();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Capture failed');
    } finally {
      setBusy(false);
    }
  };

  const freshness = freshnessLabel(status);
  const counts = status?.counts || null;
  const identity = status?.identity || null;
  const profile = status?.permission_profile;
  const audit = status?.audit_reference;
  const captureObservation = (capture?.observation || null) as Record<string, unknown> | null;
  const capturePayload = (captureObservation?.payload || null) as Record<string, unknown> | null;

  return (
    <section className="panel subsystem-panel desktop-commander-panel">
      <div className="section-toolbar">
        <div>
          <h2>Desktop Commander</h2>
          <small>
            {status?.checked_at_iso
              ? `Checked ${new Date(String(status.checked_at_iso)).toLocaleTimeString()} · observation only`
              : 'Waiting for the Niblit Desktop Adapter'}
          </small>
        </div>
        <div className="toolbar-actions">
          <span className={`dc-state dc-state--${freshness.kind}`}>{freshness.label}</span>
          <button onClick={() => void observeNow()} disabled={busy}>{busy ? 'Working…' : 'Observe now'}</button>
          <button onClick={() => void captureNow()} disabled={busy}>Capture screen</button>
          <button onClick={() => setPaused(!paused)} aria-pressed={paused}>
            {paused ? 'Resume updates' : 'Pause updates'}
          </button>
        </div>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {!status?.configuration?.token_configured && status && (
        <p role="status" className="muted">
          No Niblit credential is configured at {status.configuration?.token_path || 'the adapter token path'}.
          The panel reports Unauthorized and does not substitute simulated data.
        </p>
      )}

      <div className="snapshot-grid">
        <Value label="Connection" value={status?.reachable ? 'Reachable' : status?.state} />
        <Value label="Authenticated identity" value={identity?.client_id} />
        <Value label="Permission profile" value={profile?.profile} />
        <Value label="Allowed actions" value={profile?.action_count} />
        <Value label="Desktop Commander version" value={status?.commander_version} />
        <Value label="Service availability" value={status?.available ? 'Operational' : status?.state} />
        <Value label="Last successful observation" value={status?.last_successful_observation?.at_iso} />
        <Value label="Observation age" value={status?.counts_age_seconds != null ? `${status.counts_age_seconds}s` : null} />
        <Value label="Monitors" value={counts ? counts.monitors : null} />
        <Value label="Windows" value={counts ? counts.windows : null} />
        <Value label="Processes" value={counts ? counts.processes : null} />
        <Value
          label="Audit chain"
          value={audit ? `${audit.chain_ok ? 'verified' : 'unverified'} · ${audit.checked ?? '?'} checked · ${audit.scoped_to || 'scoped'}` : null}
        />
      </div>

      {counts && status?.counts_stale && (
        <p className="muted" role="status">
          Counts are the last successful observation
          {status.counts_age_seconds != null ? ` (${Math.round(status.counts_age_seconds)}s ago)` : ''}
          {' '}and are not current.
        </p>
      )}

      <div className="dc-detail">
        <h3>Permission context</h3>
        <p className="muted">
          Ceiling {identity?.max_level ?? '—'} · effective level {identity?.effective_level ?? '—'} · auth{' '}
          {identity?.auth_kind || '—'}. Observation only: no input, UI Automation invocation, clipboard write,
          file write, terminal execution or process termination is offered by this panel.
        </p>
      </div>

      {capture && (
        <div className="dc-detail">
          <h3>Last capture</h3>
          <p>
            State <strong>{String(capture.state ?? 'unknown')}</strong> ·{' '}
            {capturePayload?.sha256_matches ? 'SHA-256 re-read from the served PNG matches'
              : 'SHA-256 could not be confirmed'}
            {capturePayload?.bytes_read ? ` · ${String(capturePayload.bytes_read)} bytes` : ''}
            {capturePayload?.pixel_size ? ` · ${(capturePayload.pixel_size as unknown[]).join('×')} px` : ''}
            {capturePayload?.is_blank === true ? ' · frame is blank' : ''}
          </p>
          <p className="muted">
            Captured by the real Windows engine through Desktop Commander. The image stays in Desktop
            Commander&apos;s capture directory; Niblit keeps only its hash and metadata.
          </p>
        </div>
      )}

      <div className="dc-detail">
        <h3>Recent observations</h3>
        {history.length === 0 ? (
          <p className="muted">No observations recorded yet.</p>
        ) : (
          <div className="catalogue-table">
            <table>
              <thead>
                <tr><th>Observed</th><th>Data</th><th>Class</th><th>Verified</th><th>Age</th><th>Request</th><th>Audit</th></tr>
              </thead>
              <tbody>
                {history.map((row) => (
                  <tr key={row.observation_id}>
                    <td>{row.observed_at_iso ? new Date(row.observed_at_iso).toLocaleTimeString() : '—'}</td>
                    <td>{row.data_type}</td>
                    <td><span className={`dc-class dc-class--${row.classification.toLowerCase()}`}>{row.classification}</span></td>
                    <td>{row.verification || '—'}</td>
                    <td>{row.age_seconds != null ? `${row.age_seconds}s` : '—'}</td>
                    <td title={row.request_id}>{row.request_id ? row.request_id.slice(0, 14) : '—'}</td>
                    <td title={row.audit_id}>{row.audit_id ? row.audit_id.slice(0, 10) : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="dc-detail">
        <h3>Authentication failures and service availability</h3>
        {status?.recent_failures?.length
          ? (
            <ul className="activity-list">
              {status.recent_failures.map((failure, index) => (
                <li key={`${failure.request_id || failure.action}-${index}`} className="activity-item">
                  <span className="activity-item__type">{failure.action || 'request'} · {failure.state}</span>
                  <span className="activity-item__time">{failure.error_code || failure.message || ''}</span>
                </li>
              ))}
            </ul>
          )
          : <p className="muted">No authentication or transport failures recorded.</p>}
      </div>
    </section>
  );
}
