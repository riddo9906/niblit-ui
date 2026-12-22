import { useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { apiUrl } from '../config/api';
import { cn } from '../lib/utils';

/**
 * Cross-pillar observability. Traces and spans come from Core's JSONL
 * OpenTelemetry exporter; a span is shown only if the subsystem actually
 * emitted it. A trace with no Lean span does not pretend Lean participated.
 */

interface TraceSummary {
  trace_id?: string;
  id?: string;
  span_count?: number;
  services?: string[];
  root?: string;
  root_service?: string;
  start_time?: string;
  started_at?: string;
  ended_at?: string;
  duration_ms?: number;
  errors?: number;
  status?: string;
  root_operation?: string;
}

interface Span {
  span_id?: string;
  trace_id?: string;
  parent_span_id?: string | null;
  parent_id?: string | null;
  name?: string;
  service?: string;
  service_name?: string;
  start_time?: string;
  end_time?: string;
  duration_ms?: number;
  status?: string;
  attributes?: Record<string, unknown>;
}

interface TraceDetail {
  trace_id?: string;
  spans?: Span[];
  services?: string[];
}

async function getJson<T>(path: string): Promise<T> {
  const response = await fetch(apiUrl(path));
  const payload = await response.json().catch(() => null);
  if (!response.ok) throw new Error(payload?.detail || payload?.error || `HTTP ${response.status}`);
  return payload as T;
}

export default function ActivityPage() {
  const [params, setParams] = useSearchParams();
  const [traces, setTraces] = useState<TraceSummary[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [detail, setDetail] = useState<TraceDetail | null>(null);
  const [status, setStatus] = useState<Record<string, unknown> | null>(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const selected = params.get('trace') || '';

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    Promise.all([
      getJson<{ traces: TraceSummary[]; total?: number; count?: number }>('/telemetry/traces?limit=40'),
      getJson<Record<string, unknown>>('/telemetry/status'),
    ]).then(([list, telemetry]) => {
      if (controller.signal.aborted) return;
      setTraces(list.traces ?? []);
      setTotal(list.count ?? list.total ?? null);
      setStatus(telemetry);
      setError('');
    }).catch((cause: Error) => {
      if (!controller.signal.aborted) setError(cause.message);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!selected) { setDetail(null); return; }
    const controller = new AbortController();
    getJson<TraceDetail>(`/telemetry/traces/${encodeURIComponent(selected)}`)
      .then((payload) => { if (!controller.signal.aborted) setDetail(payload); })
      .catch((cause: Error) => { if (!controller.signal.aborted) setError(cause.message); });
    return () => controller.abort();
  }, [selected]);

  const spanRows = useMemo(() => {
    const spans = detail?.spans ?? [];
    return [...spans].sort((a, b) => String(a.start_time || '').localeCompare(String(b.start_time || '')));
  }, [detail]);

  const services = useMemo(() => {
    const set = new Set<string>();
    for (const trace of traces) for (const service of trace.services ?? []) set.add(service);
    return [...set];
  }, [traces]);

  return (
    <div className="activity-page">
      <header className="page-head">
        <div>
          <p className="launcher__eyebrow">SYSTEM · ACTIVITY</p>
          <h1>Cross-pillar traces</h1>
          <p>One operation, every subsystem that actually participated. Exported by Core, Cloud, Lean and Desktop as OpenTelemetry spans.</p>
        </div>
        {status && (
          <div className="activity-status">
            <span>Exporter</span>
            <code>{String(status.exporter ?? status.status ?? 'active')}</code>
          </div>
        )}
      </header>

      {error && <div className="search-error" role="alert">{error}</div>}

      <div className="activity-layout">
        <aside className="activity-list">
          <div className="activity-list__head">
            <h2>Traces</h2>
            <span>{total != null ? `${total} total` : traces.length}</span>
          </div>
          {loading && <p className="muted">Reading the trace index…</p>}
          {!loading && traces.length === 0 && <p className="muted">No trace has been recorded by this runtime yet.</p>}
          <ul>
            {traces.map((trace) => {
              const id = trace.trace_id || trace.id || '';
              return (
                <li key={id}>
                  <button
                    type="button"
                    className={cn('activity-trace', selected === id && 'activity-trace--active')}
                    onClick={() => setParams(id ? { trace: id } : {})}
                  >
                    <code>{id.slice(0, 18)}</code>
                    <span>{trace.root || trace.root_operation || trace.status || 'operation'}</span>
                    <span className="activity-trace__meta">
                      {trace.span_count ?? '?'} spans · {(trace.start_time || trace.started_at) ? new Date(String(trace.start_time || trace.started_at)).toLocaleTimeString() : 'time unreported'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
          {services.length > 0 && (
            <p className="activity-services">Services observed: {services.join(', ')}</p>
          )}
        </aside>

        <section className="activity-detail">
          {!selected && <p className="muted">Select a trace to see its spans in execution order.</p>}
          {selected && !detail && <p className="muted">Loading {selected}…</p>}
          {detail && (
            <>
              <div className="activity-detail__head">
                <h2><code>{selected}</code></h2>
                <span>{spanRows.length} spans · {(detail.services ?? []).join(', ') || 'service identity unreported'}</span>
              </div>
              <table className="activity-table">
                <thead>
                  <tr><th>Span</th><th>Service</th><th>Operation</th><th>Duration</th><th>Status</th></tr>
                </thead>
                <tbody>
                  {spanRows.map((span, index) => (
                    <tr key={span.span_id || index}>
                      <td><code>{(span.span_id || String(index)).slice(0, 12)}</code></td>
                      <td>{span.service || span.service_name || '—'}</td>
                      <td>
                        <span style={{ paddingLeft: (span.parent_id || span.parent_span_id) ? 10 : 0 }}>
                          {(span.parent_id || span.parent_span_id) ? '↳ ' : ''}{span.name || 'span'}
                        </span>
                      </td>
                      <td>{typeof span.duration_ms === 'number' ? `${span.duration_ms.toFixed(1)} ms` : '—'}</td>
                      <td><span className={`search-badge search-badge--${String(span.status || '').toLowerCase() === 'error' ? 'bad' : 'ok'}`}>{span.status || 'ok'}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <details className="activity-raw">
                <summary>Non-sensitive span attributes</summary>
                <pre>{JSON.stringify(spanRows.map((span) => ({ name: span.name, attributes: span.attributes })), null, 2).slice(0, 12_000)}</pre>
              </details>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
