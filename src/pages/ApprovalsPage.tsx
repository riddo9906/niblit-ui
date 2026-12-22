import { useCallback, useEffect, useState } from 'react';
import { accessApprovalsApi, type JsonRecord } from '../services/accessApprovalsApi';

const MCP_CLIENTS = [
  { id: 'freebuff.agent', label: 'Freebuff', note: 'Read-only: niblit.read and niblit.tasks.write. No approval scope.' },
  { id: 'gemini.collaborator', label: 'Gemini', note: 'Read, skill discovery and governed proposals. No approval scope.' },
  { id: 'gordon.collaborator', label: 'Gordon', note: 'Same read, skill discovery and governed proposal surface as Gemini. No approval scope.' },
];

function errorText(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function fmtTime(value: unknown) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return '—';
  return new Date(value * 1000).toLocaleString();
}

function shortHash(value: unknown) {
  const text = typeof value === 'string' ? value : '';
  return text ? `${text.slice(0, 12)}…${text.slice(-8)}` : '—';
}

export default function ApprovalsPage() {
  const [data, setData] = useState<JsonRecord | null>(null);
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [liveForm, setLiveForm] = useState({ action: 'open', symbol: 'BTCUSDm', side: 'buy', volume: '0.01', stop_loss: '', take_profit: '' });
  const [livePreview, setLivePreview] = useState<JsonRecord | null>(null);

  const load = useCallback(async () => {
    try {
      setError('');
      setData(await accessApprovalsApi.overview());
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const run = async (label: string, action: () => Promise<unknown>, success: string) => {
    setBusy(label); setError(''); setMessage('');
    try {
      await action();
      setMessage(success);
      await load();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy('');
    }
  };

  const shopify = data?.shopify ?? {};
  const mcp = data?.mcp ?? {};
  const training = data?.training ?? {};
  const live = data?.live ?? {};
  const products: JsonRecord[] = Array.isArray(shopify.products) ? shopify.products : [];
  const drafts: JsonRecord[] = Array.isArray(shopify.drafts) ? shopify.drafts : [];
  const gateways: JsonRecord[] = Array.isArray(mcp.gateways) ? mcp.gateways : [];
  const trainingHistory: JsonRecord[] = Array.isArray(training.history) ? training.history : [];
  const livePending: JsonRecord[] = Array.isArray(live.pending_approvals) ? live.pending_approvals : [];
  const agentTools = data?.agent_tools ?? {};
  const agentToolPending: JsonRecord[] = Array.isArray(agentTools.items) ? agentTools.items : [];

  return (
    <div className="page-stack">
      <div className="page-header">
        <div>
          <h1>Approvals</h1>
          <p className="muted">Core is the single approval authority. Every decision is bound to the exact action, single-use where it executes, and audited.</p>
        </div>
        <button className="btn" onClick={() => void load()} disabled={!!busy}>Refresh all</button>
      </div>

      {message && <div className="panel" role="status">{message}</div>}
      {error && <div className="panel" role="alert" style={{ borderColor: '#b42318' }}>{error}</div>}

      <section className="panel">
        <div className="panel__header">
          <h2>Shopify write access</h2>
          <button className="btn" disabled={!!busy} onClick={() => void run('shopify-recheck', accessApprovalsApi.shopifyRecheck, 'Shopify rechecked (read-only).')}>
            {busy === 'shopify-recheck' ? 'Rechecking…' : 'Recheck'}
          </button>
        </div>
        {shopify.error ? <p className="muted">Status unavailable: {shopify.error} {shopify.detail}</p> : (
          <>
            <p className="muted">Read-only status. Granted scopes: {Array.isArray(shopify.granted_scopes) ? shopify.granted_scopes.join(', ') || 'none' : '—'}. Missing: {Array.isArray(shopify.missing_scopes) && shopify.missing_scopes.length ? shopify.missing_scopes.join(', ') : 'none'}.</p>
            {Array.isArray(shopify.missing_scopes) && shopify.missing_scopes.length > 0 && (
              <ol className="muted">
                {(shopify.dev_dashboard_steps ?? []).map((step: string) => <li key={step}>{step}</li>)}
              </ol>
            )}
            <h3>Products</h3>
            <div className="table-wrap"><table>
              <thead><tr><th>Title</th><th>Status</th><th>Variants</th></tr></thead>
              <tbody>
                {products.map((product) => (
                  <tr key={String(product.id)}>
                    <td>{product.title}</td><td>{product.status}</td>
                    <td>{(product.variants ?? []).map((v: JsonRecord) => `${v.title}: ${v.price} ZAR / stock ${v.inventory_quantity}`).join('; ')}</td>
                  </tr>
                ))}
                {products.length === 0 && <tr><td colSpan={3} className="muted">No products returned.</td></tr>}
              </tbody>
            </table></div>
            <h3>Drafts</h3>
            <div className="table-wrap"><table>
              <thead><tr><th>ID</th><th>Kind</th><th>Status</th><th>Hash</th><th>Decision</th></tr></thead>
              <tbody>
                {drafts.map((draft) => (
                  <tr key={String(draft.id)}>
                    <td>{draft.id}</td><td>{draft.kind}</td><td>{draft.status}</td><td title={String(draft.payload_hash ?? '')}>{shortHash(draft.payload_hash)}</td>
                    <td>
                      {draft.status === 'pending' && (
                        <>
                          <button className="btn" disabled={!!busy} onClick={() => void run(`draft-${draft.id}`, () => accessApprovalsApi.shopifyDecision(String(draft.id), true, String(draft.payload_hash ?? '')), 'Draft approved, applied and read back verified.')}>Approve</button>{' '}
                          <button className="btn" disabled={!!busy} onClick={() => void run(`draft-${draft.id}`, () => accessApprovalsApi.shopifyDecision(String(draft.id), false, String(draft.payload_hash ?? '')), 'Draft rejected.')}>Reject</button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
                {drafts.length === 0 && <tr><td colSpan={5} className="muted">No drafts. The draft list is honestly empty.</td></tr>}
              </tbody>
            </table></div>
          </>
        )}
      </section>

      <section className="panel">
        <div className="panel__header">
          <h2>MCP access</h2>
          <div>
            <button className="btn" disabled={!!busy} onClick={() => void run('mcp-all', accessApprovalsApi.mcpApproveAll, 'Known-client pending requests approved.')}>Approve all known</button>{' '}
            <button className="btn" disabled={!!busy} onClick={() => void run('afk', () => accessApprovalsApi.mcpAfk(!mcp.afk?.enabled), mcp.afk?.enabled ? 'AFK auto-approval off.' : 'AFK auto-approval on for known clients only.')}>
              {mcp.afk?.enabled ? 'Turn AFK off' : 'Turn AFK on'}
            </button>
          </div>
        </div>
        <p className="muted">AFK is {mcp.afk?.enabled ? 'ON' : 'OFF'} by default. Known clients come from the boot approval file allow_clients: {Array.isArray(mcp.known_clients) && mcp.known_clients.length ? mcp.known_clients.join(', ') : 'none'}. Unknown clients always wait for one-time approval.</p>
        <div className="grid-3">
          {MCP_CLIENTS.map((client) => (
            <div key={client.id} className="panel">
              <strong>{client.label}</strong>
              <div className="muted">{client.id}</div>
              <p className="muted">{client.note}</p>
            </div>
          ))}
        </div>
        {gateways.map((gateway) => (
          <div key={String(gateway.gateway)}>
            <h3>Gateway: {gateway.gateway}</h3>
            {gateway.error && <p className="muted">Unavailable: {gateway.error}</p>}
            <h4>Pending requests</h4>
            <div className="table-wrap"><table>
              <thead><tr><th>Client</th><th>Scopes</th><th>Expires</th><th>Known</th><th>Decision</th></tr></thead>
              <tbody>
                {(gateway.pending ?? []).map((item: JsonRecord) => (
                  <tr key={String(item.request_id)}>
                    <td>{item.client_name}<div className="muted">{item.client_id}</div></td>
                    <td>{(item.scopes ?? []).join(', ')}</td>
                    <td>{fmtTime(item.expires_at)}</td>
                    <td>{item.known ? 'yes' : 'no — waits for one-time approval'}</td>
                    <td>
                      <button className="btn" disabled={!!busy} onClick={() => void run(`mcp-${item.request_id}`, () => accessApprovalsApi.mcpDecision(String(item.gateway), String(item.request_id), true, String(item.client_id), item.scopes ?? []), 'MCP request approved.')}>Approve</button>{' '}
                      <button className="btn" disabled={!!busy} onClick={() => void run(`mcp-${item.request_id}`, () => accessApprovalsApi.mcpDecision(String(item.gateway), String(item.request_id), false, String(item.client_id), item.scopes ?? []), 'MCP request denied.')}>Deny</button>
                    </td>
                  </tr>
                ))}
                {(gateway.pending ?? []).length === 0 && <tr><td colSpan={5} className="muted">No pending requests.</td></tr>}
              </tbody>
            </table></div>
            <h4>Clients</h4>
            <div className="table-wrap"><table>
              <thead><tr><th>Client</th><th>State</th><th>Scopes</th><th>Known</th></tr></thead>
              <tbody>
                {(gateway.clients ?? []).map((client: JsonRecord) => (
                  <tr key={String(client.client_id)}>
                    <td>{client.client_name}<div className="muted">{client.client_id}</div></td>
                    <td>{client.state}</td><td>{(client.scopes ?? []).join(', ')}</td><td>{client.known ? 'yes' : 'no'}</td>
                  </tr>
                ))}
                {(gateway.clients ?? []).length === 0 && <tr><td colSpan={4} className="muted">No clients registered on this gateway yet.</td></tr>}
              </tbody>
            </table></div>
          </div>
        ))}
        {gateways.length === 0 && <p className="muted">No gateway OAuth databases found under the policy directory.</p>}
      </section>

      <section className="panel">
        <div className="panel__header">
          <h2>Agent desktop tool approvals</h2>
        </div>
        <p className="muted">One-time Core approvals for governed desktop file mutations (write, edit, create directory, delete, restore backup, multi-file apply, move and copy). Each decision is bound to the exact principal, tool, workspace, target path and content or edit digest. The preview shows what will change before you approve; old overwrites, edits and deletes are backed up under the Buffy backup folder.</p>
        <div className="table-wrap"><table>
          <thead><tr><th>Principal</th><th>Tool</th><th>Target</th><th>Preview</th><th>Digest</th><th>Expires</th><th>Decision</th></tr></thead>
          <tbody>
            {agentToolPending.map((row) => (
              <tr key={String(row.approval_id)}>
                <td>{row.principal_id}</td>
                <td>{row.tool_name}</td>
                <td style={{ wordBreak: 'break-all' }}>{row.target_path ?? '—'}</td>
                <td style={{ minWidth: 280 }}>
                  {row.preview?.summary && <div><strong>{row.preview.summary}</strong></div>}
                  {row.preview?.diff && (
                    <pre style={{ maxHeight: 220, overflow: 'auto', whiteSpace: 'pre-wrap', fontSize: 11 }}>{row.preview.diff}</pre>
                  )}
                  {row.preview?.truncated && <div className="muted">Preview truncated.</div>}
                  {!row.preview?.summary && !row.preview?.diff && <span className="muted">—</span>}
                </td>
                <td title={String(row.action_digest ?? '')}>{shortHash(row.action_digest)}</td>
                <td>{fmtTime(row.expires_at)}</td>
                <td>
                  <button className="btn" disabled={!!busy} onClick={() => void run(`agent-tool-${row.approval_id}`, () => accessApprovalsApi.agentToolDecision(String(row.approval_id), true, String(row.action_digest ?? '')), 'Agent tool approval approved. The exact action can now be retried once.')}>Approve</button>{' '}
                  <button className="btn" disabled={!!busy} onClick={() => void run(`agent-tool-${row.approval_id}`, () => accessApprovalsApi.agentToolDecision(String(row.approval_id), false, String(row.action_digest ?? '')), 'Agent tool approval denied.')}>Deny</button>
                </td>
              </tr>
            ))}
            {agentToolPending.length === 0 && <tr><td colSpan={7} className="muted">No pending agent desktop tool approvals.</td></tr>}
          </tbody>
        </table></div>
      </section>

      <section className="panel">
        <div className="panel__header">
          <h2>Training run approval</h2>
          <button className="btn" disabled={!!busy || !training.present} onClick={() => void run('training-issue', accessApprovalsApi.trainingIssue, 'One Core approval record issued. No run started.')}>Issue one approval</button>
        </div>
        {!training.present ? <p className="muted">No training proposal file exists at {training.proposal_path ?? 'runtime-state/approval-proposals/training-run.json'}. Showing none.</p> : (
          <>
            <p className="muted">Read-only proposal: {training.proposal_path}. No auto approval, no consume, no run start.</p>
            <dl className="kv">
              <dt>Dataset path</dt><dd>{training.dataset_path ?? '—'}</dd>
              <dt>Dataset full hash</dt><dd style={{ wordBreak: 'break-all' }}>{training.dataset_hash ?? '—'}</dd>
              <dt>Base model</dt><dd>{training.base_model ?? '—'}</dd>
              <dt>Config</dt><dd><pre>{JSON.stringify(training.config ?? {}, null, 2)}</pre></dd>
              <dt>Config hash</dt><dd style={{ wordBreak: 'break-all' }}>{training.config_hash ?? '—'}</dd>
              <dt>Expected run time</dt><dd>{String(training.expected_run_time ?? '—')}</dd>
              <dt>Action digest</dt><dd style={{ wordBreak: 'break-all' }}>{training.action_digest ?? '—'}</dd>
            </dl>
          </>
        )}
        <h3>Approval records</h3>
        <div className="table-wrap"><table>
          <thead><tr><th>ID</th><th>Status</th><th>Digest</th><th>Expires</th><th>Decision</th></tr></thead>
          <tbody>
            {trainingHistory.map((row) => (
              <tr key={String(row.id)}>
                <td>{row.id}</td><td>{row.effective_status ?? row.status}</td>
                <td title={String(row.action_digest ?? '')}>{shortHash(row.action_digest)}</td><td>{fmtTime(row.expires_at)}</td>
                <td>
                  {(row.effective_status ?? row.status) === 'pending' && (
                    <>
                      <button className="btn" disabled={!!busy} onClick={() => void run(`training-${row.id}`, () => accessApprovalsApi.trainingDecision(String(row.id), true, String(row.action_digest ?? '')), 'Training approval approved. Not consumed; no run started.')}>Approve</button>{' '}
                      <button className="btn" disabled={!!busy} onClick={() => void run(`training-${row.id}`, () => accessApprovalsApi.trainingDecision(String(row.id), false, String(row.action_digest ?? '')), 'Training approval denied.')}>Deny</button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {trainingHistory.length === 0 && <tr><td colSpan={5} className="muted">No training approval records.</td></tr>}
          </tbody>
        </table></div>
      </section>

      <section className="panel">
        <div className="panel__header">
          <h2>Live orders</h2>
          <span className="muted">Live execution: {live.live_enabled ? 'ENABLED' : 'disabled'}</span>
          <button className="btn" disabled={!!busy} onClick={() => void run('live-switch', async () => {
            if (!live.live_enabled && !window.confirm('Enable live orders? Every live order still needs your Approve on the card. Caps stay fixed at 0.01 lots, one open position, one order a day.')) return;
            await accessApprovalsApi.liveSwitch(!live.live_enabled);
          }, live.live_enabled ? 'Live switch turned off. No live order was sent.' : 'Live switch turned on. No live order was sent.')}>
            {live.live_enabled ? 'Switch live off' : 'Enable live orders'}
          </button>
        </div>
        <p className="muted">One trade path: adapter preview, single-use Core ticket bound to the exact order, then on approval Core lease to the Cloud executor and the portable terminal, with fill read back from the broker. Demo is always open; live stays off until the switch above is on and you press Approve on the card. Fixed caps: 0.01 lots, one open position, one live order a day, no second same-symbol live order inside 15 minutes.</p>
        {live.error && <p className="muted">Live status unavailable: {live.error} {live.detail}</p>}
        <h3>Preview (no send)</h3>
        <div className="form-row">
          <label>Action <select value={liveForm.action} onChange={(e) => setLiveForm({ ...liveForm, action: e.target.value })}><option value="open">open</option><option value="close">close</option></select></label>
          <label>Symbol <input value={liveForm.symbol} onChange={(e) => setLiveForm({ ...liveForm, symbol: e.target.value })} /></label>
          <label>Side <select value={liveForm.side} onChange={(e) => setLiveForm({ ...liveForm, side: e.target.value })}><option value="buy">buy</option><option value="sell">sell</option></select></label>
          <label>Volume <input value={liveForm.volume} onChange={(e) => setLiveForm({ ...liveForm, volume: e.target.value })} /></label>
          <label>Stop loss <input value={liveForm.stop_loss} onChange={(e) => setLiveForm({ ...liveForm, stop_loss: e.target.value })} /></label>
          <label>Take profit <input value={liveForm.take_profit} onChange={(e) => setLiveForm({ ...liveForm, take_profit: e.target.value })} /></label>
          <button className="btn" disabled={!!busy} onClick={() => void run('live-preview', async () => {
            const body: JsonRecord = { action: liveForm.action, symbol: liveForm.symbol, side: liveForm.side, volume: Number(liveForm.volume) };
            if (liveForm.stop_loss.trim()) body.stop_loss = Number(liveForm.stop_loss);
            if (liveForm.take_profit.trim()) body.take_profit = Number(liveForm.take_profit);
            const result = await accessApprovalsApi.livePreview(body);
            setLivePreview(result);
          }, 'Live preview created. Nothing was sent.')}>Preview</button>
        </div>
        {livePreview && (
          <div className="panel">
            <p>Ticket: <strong>{livePreview.ticket}</strong> · Approval: <strong>{livePreview.approval_id}</strong></p>
            <pre>{JSON.stringify(livePreview.review ?? {}, null, 2)}</pre>
            <button className="btn" disabled={!!busy} onClick={() => void run('live-confirm', async () => {
              await accessApprovalsApi.liveConfirm(String(livePreview.approval_id), String(livePreview.ticket), String(livePreview.action_digest));
              setLivePreview(null);
            }, 'Live approval consumed; Cloud executor sent the order and returned the broker fill.')}>Approve and send live order</button>{' '}
            <button className="btn" disabled={!!busy} onClick={() => void run('live-deny', async () => {
              await accessApprovalsApi.liveDeny(String(livePreview.approval_id), String(livePreview.ticket), String(livePreview.action_digest));
              setLivePreview(null);
            }, 'Live order denied. Nothing sent.')}>Deny</button>
          </div>
        )}
        <h3>Pending live approvals</h3>
        <div className="table-wrap"><table>
          <thead><tr><th>ID</th><th>Digest</th><th>Expires</th></tr></thead>
          <tbody>
            {livePending.map((row) => <tr key={String(row.id)}><td>{row.id}</td><td title={String(row.action_digest ?? '')}>{shortHash(row.action_digest)}</td><td>{fmtTime(row.expires_at)}</td></tr>)}
            {livePending.length === 0 && <tr><td colSpan={3} className="muted">No pending live approvals.</td></tr>}
          </tbody>
        </table></div>
      </section>
    </div>
  );
}
