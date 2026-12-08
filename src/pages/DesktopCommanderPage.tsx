import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import {
  desktopCommanderApi,
  type AuditRecord,
  type DesktopCommanderStatus,
  type DesktopCommanderTool,
  type ExecutionOutcome,
} from '../services/desktopCommanderApi';
import { cn } from '../lib/utils';

/**
 * Desktop Commander workspace.
 *
 * Read and observe broadly; write only inside the verified workspace. The UI
 * enforces nothing on its own — it sends the tool and arguments to Core's
 * gateway, which resolves the path, applies the policy, audits the decision and
 * returns the outcome. The approval control below is an explicit operator
 * grant, not a client-side permission.
 */

type Values = Record<string, string | boolean>;

const WRITE_OR_PROCESS = new Set(['write', 'process']);

function initialValues(tool: DesktopCommanderTool | undefined): Values {
  const values: Values = {};
  if (!tool) return values;
  for (const [key, field] of Object.entries(tool.input_schema.properties ?? {})) {
    values[key] = field.type === 'boolean' ? false : '';
  }
  return values;
}

function toArguments(tool: DesktopCommanderTool, values: Values): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(tool.input_schema.properties ?? {})) {
    const value = values[key];
    if (field.type === 'boolean') { args[key] = Boolean(value); continue; }
    if (value === '' || value === undefined) continue;
    if (field.type === 'integer' || field.type === 'number') { args[key] = Number(value); continue; }
    if (field.type === 'array') {
      args[key] = String(value).split('\n').map((item) => item.trim()).filter(Boolean);
      continue;
    }
    args[key] = value;
  }
  return args;
}

export default function DesktopCommanderPage() {
  const [status, setStatus] = useState<DesktopCommanderStatus | null>(null);
  const [tools, setTools] = useState<DesktopCommanderTool[]>([]);
  const [audit, setAudit] = useState<AuditRecord[]>([]);
  const [selectedId, setSelectedId] = useState('desktop.get_overview');
  const [values, setValues] = useState<Values>({});
  const [approve, setApprove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [outcome, setOutcome] = useState<ExecutionOutcome | null>(null);

  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const [state, catalogue, trail] = await Promise.all([
        desktopCommanderApi.status(signal),
        desktopCommanderApi.tools(signal),
        desktopCommanderApi.audit(20, signal),
      ]);
      if (signal?.aborted) return;
      setStatus(state);
      setTools(catalogue.tools);
      setAudit(trail.records);
      setError('');
    } catch (cause) {
      if (!signal?.aborted) setError(cause instanceof Error ? cause.message : 'Desktop Commander unavailable');
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh]);

  const selected = useMemo(() => tools.find((tool) => tool.id === selectedId), [tools, selectedId]);
  // Reset the form only when a different tool is selected. Depending on the
  // selected object wiped the execution outcome whenever refresh() replaced
  // the tool list immediately after a run.
  const selectedKey = selected?.id ?? '';
  useEffect(() => { setValues(initialValues(selected)); setOutcome(null); setApprove(false); }, [selectedKey]);

  async function execute() {
    if (!selected) return;
    setBusy(true);
    setError('');
    setOutcome(null);
    try {
      const result = await desktopCommanderApi.execute(
        selected.id, toArguments(selected, values),
        WRITE_OR_PROCESS.has(selected.operation) ? approve : false,
      );
      setOutcome(result);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Execution failed');
    } finally {
      setBusy(false);
    }
  }

  const grouped = useMemo(() => {
    const order = ['read', 'write', 'process'];
    return order.map((operation) => ({ operation, items: tools.filter((tool) => tool.operation === operation) }))
      .filter((group) => group.items.length > 0);
  }, [tools]);

  return (
    <div className="desktop-commander-page">
      <header className="page-head">
        <div>
          <p className="launcher__eyebrow">OPERATIONS · DESKTOP COMMANDER</p>
          <h1>Governed desktop access</h1>
          <p>
            Niblit observes and reads the wider desktop you can already access. All file creation and
            modification is confined to one verified workspace root, enforced at this gateway — not by the UI.
          </p>
        </div>
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button type="button" onClick={() => void refresh()} disabled={busy}>Re-check status</button>
          <button
            type="button"
            onClick={() => {
              if (isTauri()) {
                void invoke('open_standalone_ndc').catch((err) => setError(String(err)));
              } else {
                window.open('http://127.0.0.1:8796/', '_blank', 'noreferrer');
              }
            }}
          >
            Launch Standalone NDC ↗
          </button>
        </div>
      </header>

      {error && <div className="search-error" role="alert">{error}</div>}

      <section className="dcw-policy">
        <div className="dcw-policy__item">
          <span>Write root</span>
          <code>{status?.workspace.root || 'unresolved'}</code>
        </div>
        <div className="dcw-policy__item">
          <span>Configured by</span>
          <code>{status?.workspace.configured_by || '—'}</code>
        </div>
        <div className="dcw-policy__item">
          <span>Policy</span>
          <code>{status?.policy_version || '—'}</code>
        </div>
        <div className="dcw-policy__item">
          <span>Audit log</span>
          <code>{status?.audit.path || '—'}</code>
        </div>
      </section>

      {status?.workspace.error && (
        <div className="search-error" role="alert">
          Workspace root invalid ({status.workspace.error.code}): {status.workspace.error.detail}
        </div>
      )}

      <div className="dcw-layout">
        <aside className="dcw-tools">
          {grouped.map((group) => (
            <div key={group.operation} className="dcw-tool-group">
              <h2>{group.operation === 'process' ? 'Process execution (approval)' : `${group.operation} (${group.items.length})`}</h2>
              {group.items.map((tool) => (
                <button
                  key={tool.id}
                  type="button"
                  className={cn('dcw-tool', selectedId === tool.id && 'dcw-tool--active')}
                  onClick={() => setSelectedId(tool.id)}
                >
                  <code>{tool.id}</code>
                  <span>{tool.risk_class} risk{tool.requires_authorization ? ' · approval' : ''}</span>
                </button>
              ))}
            </div>
          ))}
        </aside>

        <section className="dcw-run">
          {!selected && <p className="muted">Select a tool.</p>}
          {selected && (
            <>
              <div className="dcw-run__head">
                <h2><code>{selected.id}</code></h2>
                <span className={`search-badge search-badge--${selected.operation === 'read' ? 'ok' : 'warn'}`}>
                  {selected.operation}
                </span>
              </div>
              <p>{selected.description}</p>
              <p className="muted">Owner {selected.owner} · contract {selected.contract}</p>

              <div className="dcw-form">
                {Object.entries(selected.input_schema.properties ?? {}).map(([key, field]) => {
                  const required = (selected.input_schema.required ?? []).includes(key);
                  const id = `dcw-${key}`;
                  if (field.type === 'boolean') {
                    return (
                      <label key={key} className="dcw-field dcw-field--check">
                        <input id={id} type="checkbox" checked={Boolean(values[key])}
                               onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.checked }))} />
                        <span>{key}{required ? ' *' : ''}</span>
                      </label>
                    );
                  }
                  if (key === 'content' || field.type === 'array') {
                    return (
                      <label key={key} className="dcw-field">
                        <span>{key}{required ? ' *' : ''} {key === 'argv' ? '(one argument per line)' : ''}</span>
                        <textarea
                          id={id}
                          rows={key === 'content' ? 8 : 4}
                          value={String(values[key] ?? '')}
                          onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
                          placeholder={field.description || ''}
                        />
                      </label>
                    );
                  }
                  return (
                    <label key={key} className="dcw-field">
                      <span>{key}{required ? ' *' : ''}</span>
                      <input
                        id={id}
                        type={field.type === 'integer' || field.type === 'number' ? 'number' : 'text'}
                        value={String(values[key] ?? '')}
                        onChange={(event) => setValues((current) => ({ ...current, [key]: event.target.value }))}
                        placeholder={field.description || ''}
                      />
                    </label>
                  );
                })}
              </div>

              {WRITE_OR_PROCESS.has(selected.operation) && (
                <label className="dcw-approve">
                  <input type="checkbox" checked={approve} onChange={(event) => setApprove(event.target.checked)} />
                  <span>
                    I approve this {selected.operation === 'write' ? 'filesystem write' : 'process execution'}.
                    The gateway resolves the path and refuses anything outside the workspace.
                  </span>
                </label>
              )}

              <button type="button" className="dcw-execute" onClick={() => void execute()} disabled={busy}>
                {busy ? 'Executing…' : 'Execute through the gateway'}
              </button>
            </>
          )}

          {outcome && (
            <div className={cn('dcw-outcome', `dcw-outcome--${outcome.status}`)} role="status">
              <div className="dcw-outcome__head">
                <strong>{outcome.status}</strong>
                {outcome.code && <code>{outcome.code}</code>}
                {outcome.audit_id && <span>audit {outcome.audit_id}</span>}
                {typeof outcome.duration_ms === 'number' && <span>{outcome.duration_ms} ms</span>}
              </div>
              {outcome.detail && <p>{outcome.detail}</p>}
              {outcome.result && <pre>{JSON.stringify(outcome.result, null, 2).slice(0, 20_000)}</pre>}
            </div>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="section-toolbar">
          <div><h2>Audit trail</h2><small>Every decision, allowed or refused. Append-only JSONL in Core's data directory.</small></div>
        </div>
        {audit.length === 0 ? <p className="muted">No Desktop Commander decision recorded yet.</p> : (
          <table className="dcw-audit">
            <thead><tr><th>Time</th><th>Tool</th><th>Decision</th><th>Code</th><th>Target</th><th>Audit</th></tr></thead>
            <tbody>
              {audit.map((record) => (
                <tr key={record.audit_id}>
                  <td>{record.at}</td>
                  <td><code>{record.tool}</code></td>
                  <td><span className={`search-badge search-badge--${record.decision === 'allowed' ? 'ok' : record.decision === 'requires_approval' ? 'warn' : 'bad'}`}>{record.decision}</span></td>
                  <td>{record.code}</td>
                  <td className="dcw-audit__target" title={record.target || ''}>{record.target || '—'}</td>
                  <td><code>{record.audit_id.slice(0, 12)}</code></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
