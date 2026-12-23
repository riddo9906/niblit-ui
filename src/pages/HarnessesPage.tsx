import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { HarnessApiError, harnessApi, type JsonRecord } from '../services/harnessApi';
import './harnesses.css';

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function statusTone(status: unknown) {
  const text = String(status || '');
  if (text === 'available' || text === 'configured') return 'ok';
  if (text === 'client_found_mcp_not_configured' || text === 'enabled_not_probed') return 'warn';
  if (text === 'unavailable' || text === 'not_declared' || text === 'client_not_found') return 'bad';
  return '';
}

function readable(value: unknown) {
  if (value === null || value === undefined || value === '') return '—';
  return String(value).replace(/_/g, ' ');
}

function availableModels(item: JsonRecord): string[] {
  const listed = Array.isArray(item.available_models)
    ? item.available_models
    : (Array.isArray(item.models) ? item.models : [])
      .filter((model: JsonRecord) => model && model.available !== false && (model.capabilities?.chat ?? true) !== false)
      .map((model: JsonRecord) => model.id);
  return listed.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0);
}

export default function HarnessesPage() {
  const [data, setData] = useState<JsonRecord | null>(null);
  const [error, setError] = useState('');
  const [errorStatus, setErrorStatus] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [modelPick, setModelPick] = useState<Record<string, string>>({});

  const load = useCallback(async (probe = true) => {
    setLoading(true);
    setError('');
    setErrorStatus(null);
    try {
      const payload = await harnessApi.list(probe);
      setData(payload);
    } catch (err) {
      setError(errorText(err));
      setErrorStatus(err instanceof HarnessApiError ? err.status : null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(true); }, [load]);

  const pick = async (item: JsonRecord, model?: string) => {
    const id = String(item.id || '');
    if (!id) return;
    setBusy(id);
    setError('');
    setErrorStatus(null);
    setMessage('');
    try {
      const record = await harnessApi.select(id, model);
      const label = String(item.display_name || id);
      setMessage(`Selected ${label}${record?.model ? ` (${record.model})` : ''}.`);
      await load(false);
    } catch (err) {
      setError(errorText(err));
      setErrorStatus(err instanceof HarnessApiError ? err.status : null);
    } finally {
      setBusy('');
    }
  };

  const harnesses: JsonRecord[] = Array.isArray(data?.harnesses) ? data!.harnesses : [];
  const selection: JsonRecord = data?.selection && typeof data.selection === 'object' ? data.selection : {};
  const shared: JsonRecord = data?.shared && typeof data.shared === 'object' ? data.shared : {};
  const roadmap = shared.roadmap && typeof shared.roadmap === 'object' ? shared.roadmap : {};
  const memory = shared.memory && typeof shared.memory === 'object' ? shared.memory : {};
  const memoryScope = memory.scope && typeof memory.scope === 'object' ? memory.scope : {};
  const collab = shared.collab && typeof shared.collab === 'object' ? shared.collab : {};
  const selectedHarness = harnesses.find((item) => item.selected);

  return (
    <div className="harness-page">
      <div className="harness-hero">
        <div>
          <p className="harness-eyebrow">NIBLIT HARNESS · ONE SHARED ARCHITECTURE</p>
          <h1>Agent harnesses</h1>
          <p className="harness-lede">
            Every harness shares one workspace, one roadmap, one memory ledger, one collab room and one governed executor.
            Pick the harness Core should use for the next run, or open the playbook to see how each collaborator signs in.
          </p>
        </div>
        <div className="harness-actions">
          <Link className="harness-link" to="/playbook">Open playbook →</Link>
          <button className="btn" onClick={() => void load(true)} disabled={loading || !!busy}>
            {loading ? 'Probing…' : 'Refresh'}
          </button>
        </div>
      </div>

      {message && <div className="harness-ok" role="status">{message}</div>}

      {error && (
        <div className="harness-error" role="alert">
          <strong>Harness API unavailable:</strong> {error}
          {errorStatus === 404 && (
            <div style={{ marginTop: 6 }}>
              This Core process does not expose <code>/api/harnesses</code> yet. The routes are in the current server code;
              restart Core to load them. The playbook page does not depend on this API.
            </div>
          )}
          <div style={{ marginTop: 8 }}>
            <button className="btn" onClick={() => void load(true)} disabled={loading}>Retry</button>
          </div>
        </div>
      )}

      {data && (
        <>
          <div className="harness-banner">
            <span>Selected harness</span>
            <strong>{selectedHarness ? String(selectedHarness.display_name || selectedHarness.id) : readable(selection.harness)}</strong>
            {selection.model && <code>{String(selection.model)}</code>}
            {selection.selected_at && (
              <span>since {new Date(Number(selection.selected_at) * 1000).toLocaleString()}</span>
            )}
          </div>

          <div className="harness-shared">
            <div className="harness-fact">
              <div className="harness-fact__label">Shared workspace</div>
              <div className="harness-fact__value">{readable(shared.workspace_root)}</div>
            </div>
            <div className="harness-fact">
              <div className="harness-fact__label">Shared roadmap</div>
              <div className="harness-fact__value">{readable(roadmap.path)}{roadmap.exists === false ? ' (not created yet)' : ''}</div>
            </div>
            <div className="harness-fact">
              <div className="harness-fact__label">Memory scope</div>
              <div className="harness-fact__value">{readable(memoryScope.namespace)} / {readable(memoryScope.principal)}</div>
            </div>
            <div className="harness-fact">
              <div className="harness-fact__label">Collab room</div>
              <div className="harness-fact__value">{readable(collab.room_id)} · {readable(collab.scope)}</div>
            </div>
          </div>

          <div className="harness-grid">
            {harnesses.map((item) => {
              const id = String(item.id || '');
              const selected = Boolean(item.selected);
              const models = availableModels(item);
              const currentModel = modelPick[id]
                || (selected && typeof selection.model === 'string' ? selection.model : '')
                || models[0]
                || '';
              const detection = item.detection && typeof item.detection === 'object' ? item.detection : {};
              return (
                <article key={id} className={`harness-card${selected ? ' harness-card--selected' : ''}`}>
                  <div className="harness-card__top">
                    <div>
                      <h2>{String(item.display_name || id)}</h2>
                      <div className="harness-card__id">{id} · {readable(item.kind)}</div>
                    </div>
                    <span className={`harness-pill harness-pill--${statusTone(item.status)}`}>{readable(item.status)}</span>
                  </div>
                  <p className="harness-card__desc">{String(item.description || '')}</p>
                  <div className="harness-card__meta">
                    <span><strong>Execution:</strong> {readable(item.execution)}</span>
                    <span><strong>Profile:</strong> {readable(item.recommended_profile || (item.tool_surface === 'shared_agent_v1' ? 'shared_agent_v1 (Core loop)' : '—'))}</span>
                    {item.readonly_profile && <span><strong>Read-only profile:</strong> {String(item.readonly_profile)}</span>}
                    <span><strong>Sign-in:</strong> {readable(item.account || '—')}</span>
                    {item.config_file && <span><strong>Config:</strong> {String(item.config_file)}</span>}
                    {typeof item.model_count === 'number' && <span><strong>Models discovered:</strong> {item.model_count}</span>}
                    {detection.detail && <span><strong>Detection:</strong> {readable(detection.detail)}</span>}
                  </div>
                  {selected && <div className="harness-note">Selected for Core harness runs{selection.model ? ` with model ${selection.model}` : ''}.</div>}
                  <div className="harness-card__foot">
                    {(item.execution === 'core_governed_loop' || item.execution === 'core_codex_cli') && models.length > 0 && (
                      <select
                        aria-label={`Model for ${id}`}
                        value={currentModel}
                        onChange={(event) => setModelPick((prev) => ({ ...prev, [id]: event.target.value }))}
                        disabled={!!busy}
                      >
                        {models.map((model) => <option key={model} value={model}>{model}</option>)}
                      </select>
                    )}
                    <button
                      className="btn"
                      disabled={!!busy || selected}
                      onClick={() => void pick(item, (item.execution === 'core_governed_loop' || item.execution === 'core_codex_cli') ? currentModel || undefined : undefined)}
                    >
                      {busy === id ? 'Selecting…' : selected ? 'Selected' : 'Select harness'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>

          {Boolean(selection.harness) && !selection.runnable_from_core && (
            <div className="harness-note">
              {readable(selection.harness)} runs on your desktop through its Niblit MCP gateway, not inside Core.
              The selection is stored for reference; the app keeps its own sign-in and tools. See the playbook for sign-in.
            </div>
          )}
        </>
      )}

      {!data && !error && loading && <div className="panel">Loading harnesses and probing local models…</div>}
    </div>
  );
}
