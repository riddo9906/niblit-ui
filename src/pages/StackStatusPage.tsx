import { useCallback, useEffect, useState } from 'react';
import { apiUrl } from '../config/api';
import { sendChat, responseText } from '../services/niblitApi';

type JsonRecord = Record<string, any>;

async function getJson(path: string, timeoutMs = 30000): Promise<JsonRecord> {
  const response = await fetch(apiUrl(path), { signal: AbortSignal.timeout(timeoutMs) });
  const text = await response.text();
  let payload: unknown = null;
  if (text) { try { payload = JSON.parse(text); } catch { payload = { detail: text }; } }
  if (!response.ok) {
    const detail = (payload as JsonRecord | null)?.detail;
    throw new Error(typeof detail === 'string' ? detail : `HTTP ${response.status}`);
  }
  return (payload ?? {}) as JsonRecord;
}

async function postJson(path: string, body: JsonRecord, timeoutMs = 30000): Promise<JsonRecord> {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) { try { payload = JSON.parse(text); } catch { payload = { detail: text }; } }
  if (!response.ok) {
    const detail = (payload as JsonRecord | null)?.detail;
    throw new Error(typeof detail === 'string' ? detail : `HTTP ${response.status}`);
  }
  return (payload ?? {}) as JsonRecord;
}

function timeText(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return new Date(value * 1000).toLocaleString();
}

export default function StackStatusPage() {
  const [status, setStatus] = useState<JsonRecord | null>(null);
  const [pending, setPending] = useState<JsonRecord[]>([]);
  const [apps, setApps] = useState<JsonRecord>({});
  const [alertsOpen, setAlertsOpen] = useState<JsonRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [chatText, setChatText] = useState('');
  const [chatReply, setChatReply] = useState('');
  const [chatBusy, setChatBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setError('');
      const [statusRes, approvalsRes, appsRes] = await Promise.all([
        getJson('/api/stack/status'),
        getJson('/api/stack/apps/approvals?state=pending'),
        getJson('/api/stack/apps'),
      ]);
      setStatus(statusRes);
      setAlertsOpen(Array.isArray(statusRes.alerts_open) ? statusRes.alerts_open : []);
      setPending(Array.isArray(approvalsRes.items) ? approvalsRes.items : []);
      setApps((appsRes.apps ?? {}) as JsonRecord);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const runCheck = async () => {
    setLoading(true); setError(''); setMessage('');
    try {
      const result = await postJson('/api/stack/health', {}, 150000);
      await load();
      setMessage(result.ok ? 'Live check passed.' : `Live check failed: ${(result.failed ?? []).join(', ')}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally { setLoading(false); }
  };

  const decide = async (requestId: string, approve: boolean) => {
    setError(''); setMessage('');
    try {
      const result = await postJson(`/api/stack/apps/approvals/${encodeURIComponent(requestId)}/decision`,
        { approve, channel: 'desktop' });
      setMessage(`${requestId}: ${result.status ?? (approve ? 'approved' : 'denied')}`);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const ackAlert = async (id: string) => {
    try { await postJson(`/api/stack/alerts/${encodeURIComponent(id)}/ack`, {}); await load(); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
  };

  const send = async () => {
    const text = chatText.trim();
    if (!text) return;
    setChatBusy(true); setError('');
    try {
      const reply = await sendChat(text);
      setChatReply(responseText(reply.reply ?? reply) || (reply.error ?? ''));
      setChatText('');
    } catch (err) {
      setChatReply('Error: ' + (err instanceof Error ? err.message : String(err)));
    } finally { setChatBusy(false); }
  };

  const health = (status?.health ?? {}) as JsonRecord;
  const probes = (health.probes ?? {}) as JsonRecord;
  const failed = Array.isArray(health.failed) ? health.failed as string[] : [];
  const admission = (health.admission ?? {}) as JsonRecord;
  const appRows = Object.entries(apps);

  return (
    <div className="page-stack">
      <div className="page-header">
        <div>
          <h1>Stack status</h1>
          <p className="muted">One view: running services, failed checks, alerts, pending approvals and chat. Read-only checks run alone. Writes wait for your yes.</p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button className="btn" onClick={() => void load()} disabled={loading}>Refresh</button>
          <button className="btn" onClick={() => void runCheck()} disabled={loading}>{loading ? 'Checking…' : 'Run live check'}</button>
        </div>
      </div>

      {message && <div className="panel" role="status">{message}</div>}
      {error && <div className="panel" role="alert" style={{ borderColor: '#b42318' }}>{error}</div>}

      <div className="panel">
        <h2>Running and failed</h2>
        <p className="muted">
          Last check: {health.checked_at_iso ? String(health.checked_at_iso) : 'not run yet'} ·
          Status: <strong>{String(health.status ?? 'unknown')}</strong> ·
          Inference slot: <strong>{String(admission.state ?? 'unknown')}</strong>
          {admission.owner ? ` (${String(admission.owner)})` : ''}
        </p>
        {failed.length > 0 && <p role="alert" style={{ color: '#b42318' }}>Failed: {failed.join(', ')}</p>}
        <table className="table">
          <thead><tr><th>Check</th><th>Result</th><th>Detail</th><th>ms</th></tr></thead>
          <tbody>
            {Object.entries(probes).map(([name, raw]) => {
              const probe = (raw ?? {}) as JsonRecord;
              return (
                <tr key={name}>
                  <td>{name}</td>
                  <td>{probe.ok ? 'OK' : 'FAILED'}</td>
                  <td>{String(probe.detail ?? '')}</td>
                  <td>{String(probe.latency_ms ?? '')}</td>
                </tr>
              );
            })}
            {Object.keys(probes).length === 0 && <tr><td colSpan={4} className="muted">No check stored yet. Press Run live check.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <h2>Alerts</h2>
        {alertsOpen.length === 0
          ? <p className="muted">No open alerts.</p>
          : (
            <table className="table">
              <thead><tr><th>Time</th><th>Failed</th><th>Detail</th><th>Count</th><th></th></tr></thead>
              <tbody>
                {alertsOpen.map((alert) => (
                  <tr key={String(alert.id)}>
                    <td>{timeText(alert.last_at)}</td>
                    <td>{Array.isArray(alert.failed) ? alert.failed.join(', ') : ''}</td>
                    <td>{String(alert.detail ?? '')}</td>
                    <td>{String(alert.count ?? 1)}</td>
                    <td><button className="btn" onClick={() => void ackAlert(String(alert.id))}>Acknowledge</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
      </div>

      <div className="panel">
        <h2>Waiting for approval</h2>
        {pending.length === 0
          ? <p className="muted">Nothing waits for approval.</p>
          : (
            <table className="table">
              <thead><tr><th>Request</th><th>Caller</th><th>Action</th><th>Params</th><th>Created</th><th></th></tr></thead>
              <tbody>
                {pending.map((item) => (
                  <tr key={String(item.request_id)}>
                    <td>{String(item.request_id)}</td>
                    <td>{String(item.caller)}</td>
                    <td>{String(item.app)}.{String(item.operation)}</td>
                    <td><code>{JSON.stringify(item.params ?? {})}</code></td>
                    <td>{timeText(item.created_at)}</td>
                    <td style={{ display: 'flex', gap: 6 }}>
                      <button className="btn" onClick={() => void decide(String(item.request_id), true)}>Approve</button>
                      <button className="btn" onClick={() => void decide(String(item.request_id), false)}>Deny</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
      </div>

      <div className="panel">
        <h2>Apps and tools</h2>
        <table className="table">
          <thead><tr><th>App</th><th>Secret ready</th><th>Reads</th><th>Writes (need approval)</th></tr></thead>
          <tbody>
            {appRows.map(([name, raw]) => {
              const app = (raw ?? {}) as JsonRecord;
              return (
                <tr key={name}>
                  <td>{name}</td>
                  <td>{app.secret_ready ? 'yes' : 'no (not configured)'}</td>
                  <td>{(app.reads ?? []).join(', ') || '—'}</td>
                  <td>{(app.writes ?? []).join(', ') || '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="panel">
        <h2>Chat</h2>
        <div style={{ display: 'flex', gap: 8 }}>
          <input
            aria-label="Chat message"
            style={{ flex: 1 }}
            value={chatText}
            onChange={(e) => setChatText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); } }}
            placeholder="Ask Niblit…"
          />
          <button className="btn" onClick={() => void send()} disabled={chatBusy}>{chatBusy ? 'Sending…' : 'Send'}</button>
        </div>
        {chatReply && <pre className="panel" style={{ whiteSpace: 'pre-wrap', marginTop: 12 }}>{chatReply}</pre>}
      </div>
    </div>
  );
}
