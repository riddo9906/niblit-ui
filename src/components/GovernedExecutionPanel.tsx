import { useCallback, useEffect, useState } from 'react';
import { governedApi, type GovernedApproval, type GovernedDispatch, type GovernedMode } from '../services/marketApi';
import { cn } from '../lib/utils';

/**
 * Governed demo execution.
 *
 * Mode is persisted execution authority, not a label. Demo dispatch needs a
 * fresh single-use approval bound to the exact order request, so this panel
 * separates "request approval" from "dispatch once" and shows the receipt the
 * engine returned — including refusals. Paper is always available.
 */

const PROTECTED = '622748453';

export default function GovernedExecutionPanel() {
  const [mode, setMode] = useState<GovernedMode | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [approval, setApproval] = useState<GovernedApproval | null>(null);
  const [receipt, setReceipt] = useState<GovernedDispatch | null>(null);
  const [form, setForm] = useState({ symbol: 'ETHUSDm', side: 'buy', volume: 0.01, stop_loss: '', take_profit: '' });

  const refresh = useCallback(async () => {
    try {
      setMode(await governedApi.mode());
      setError('');
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : 'Governed control unavailable');
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const orderRequest = () => ({
    symbol: form.symbol,
    side: form.side,
    volume: Number(form.volume),
    ...(form.stop_loss ? { stop_loss: Number(form.stop_loss) } : {}),
    ...(form.take_profit ? { take_profit: Number(form.take_profit) } : {}),
  });

  async function changeMode(next: GovernedMode['mode']) {
    setBusy(true);
    setReceipt(null);
    setApproval(null);
    try {
      setMode(await governedApi.setMode(next, next === 'live'));
      setError('');
    } catch (exc) {
      setError(exc instanceof Error ? exc.message : 'Mode switch refused');
    } finally {
      setBusy(false);
    }
  }

  async function requestApproval() {
    setBusy(true);
    setReceipt(null);
    try {
      setApproval(await governedApi.approval(orderRequest()));
      setError('');
    } catch (exc) {
      setApproval(null);
      setError(exc instanceof Error ? exc.message : 'Approval refused');
    } finally {
      setBusy(false);
    }
  }

  async function dispatch() {
    if (!approval) return;
    setBusy(true);
    try {
      setReceipt(await governedApi.dispatch(approval.approval_id, orderRequest()));
      setApproval(null);
      setError('');
    } catch (exc) {
      setReceipt(null);
      setError(exc instanceof Error ? exc.message : 'Dispatch refused');
    } finally {
      setBusy(false);
    }
  }

  const capabilities = mode?.capabilities ?? {};
  const demo = capabilities.demo;

  return (
    <section className="panel gov-panel" aria-label="Governed execution">
      <header className="gov-panel__head">
        <h2>Governed execution</h2>
        <span className="gov-panel__ticket">Protected ticket {PROTECTED} always excluded</span>
      </header>

      <div className="gov-panel__modes" role="group" aria-label="Trading mode">
        {(['paper', 'demo', 'live'] as const).map((candidate) => {
          const capability = capabilities[candidate];
          const available = candidate === 'paper' ? true : capability?.available === true;
          return (
            <button
              key={candidate}
              type="button"
              className={cn('ops-btn', mode?.mode === candidate && 'ops-tab--active')}
              disabled={busy || !available}
              title={!available ? capability?.blocker ?? 'unavailable' : undefined}
              onClick={() => void changeMode(candidate)}
            >
              {candidate}
            </button>
          );
        })}
        <span className="gov-panel__mode-note">
          Persisted mode: <strong>{mode?.mode?.toUpperCase() ?? 'unavailable'}</strong>
          {mode?.persisted === false ? ' (default, not yet written)' : ''}
        </span>
      </div>

      {demo && !demo.available && (
        <p className="gov-panel__blocker">
          Demo blocked: {demo.blocker ?? 'demo_not_verified'}
          {demo.issues?.length ? ` · ${demo.issues.slice(0, 3).join(', ')}` : ''}
        </p>
      )}
      {capabilities.live && !capabilities.live.available && (
        <p className="gov-panel__blocker">Live blocked: {capabilities.live.blocker ?? 'not enabled'}</p>
      )}
      {error && <p className="gov-panel__error" role="alert">{error}</p>}

      <div className="gov-panel__order">
        <label>
          Symbol
          <input
            value={form.symbol}
            maxLength={24}
            onChange={(event) => setForm({ ...form, symbol: event.target.value })}
            disabled={busy}
          />
        </label>
        <label>
          Side
          <select
            value={form.side}
            onChange={(event) => setForm({ ...form, side: event.target.value })}
            disabled={busy}
          >
            <option value="buy">buy</option>
            <option value="sell">sell</option>
          </select>
        </label>
        <label>
          Volume
          <input
            type="number"
            min={0.01}
            step={0.01}
            value={form.volume}
            onChange={(event) => setForm({ ...form, volume: Number(event.target.value) })}
            disabled={busy}
          />
        </label>
        <label>
          Stop loss
          <input
            type="number"
            inputMode="decimal"
            value={form.stop_loss}
            onChange={(event) => setForm({ ...form, stop_loss: event.target.value })}
            disabled={busy}
          />
        </label>
        <label>
          Take profit
          <input
            type="number"
            inputMode="decimal"
            value={form.take_profit}
            onChange={(event) => setForm({ ...form, take_profit: event.target.value })}
            disabled={busy}
          />
        </label>
      </div>

      <div className="gov-panel__actions">
        <button type="button" className="ops-btn" onClick={() => void requestApproval()} disabled={busy || mode?.mode !== 'demo'}>
          Request Core approval
        </button>
        <button type="button" className="ops-btn ops-btn--danger" onClick={() => void dispatch()} disabled={busy || !approval}>
          Dispatch once
        </button>
      </div>

      {approval && (
        <dl className="gov-panel__receipt">
          <div><dt>Approval</dt><dd>{approval.approval_id}</dd></div>
          <div><dt>Expires</dt><dd>{new Date(approval.expires_at).toLocaleTimeString()}</dd></div>
          <div><dt>Single use</dt><dd>{String(approval.single_use)}</dd></div>
          <div><dt>Binding digest</dt><dd>{approval.binding_digest.slice(0, 16)}…</dd></div>
          <p className="gov-panel__hint">
            Dispatch is valid only for this exact request, once, before it expires.
          </p>
        </dl>
      )}

      {receipt && (
        <dl className="gov-panel__receipt">
          <div><dt>Dispatched</dt><dd>{String(receipt.dispatched)}</dd></div>
          <div><dt>Retcode</dt><dd>{String(receipt.broker_result?.retcode ?? '—')}</dd></div>
          <div><dt>Audit</dt><dd>{String(receipt.receipt?.result ?? '—')}</dd></div>
          <div><dt>Excluded</dt><dd>{receipt.excluded_position_id}</dd></div>
        </dl>
      )}
    </section>
  );
}
