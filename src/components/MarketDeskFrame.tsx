import { useCallback, useEffect, useMemo, useState } from 'react';
import { apiUrl } from '../config/api';

/**
 * One market surface.
 *
 * Core serves the trading desk at /market-desk/. That desk is the only surface
 * that reads the broker: live quotes, completed candles, broker inventory and
 * the reviewed paper/demo session workflow. This frame hosts it inside the app
 * tab, so the workspace has one market view and one connection instead of a
 * copy that cannot reach the terminal.
 */
export default function MarketDeskFrame({ focus = 'desk' }: { focus?: 'desk' | 'cognition' }) {
  const src = useMemo(
    () => apiUrl('/market-desk/') + (focus === 'cognition' ? '#cognition-proof' : ''),
    [focus],
  );
  const [nonce, setNonce] = useState(0);
  const [loadError, setLoadError] = useState(false);
  const [account, setAccount] = useState('Checking the broker account…');
  const [tone, setTone] = useState<'ok' | 'warn' | 'danger'>('warn');

  const refreshAccount = useCallback(async () => {
    try {
      const response = await fetch(apiUrl('/market/account'), {
        signal: AbortSignal.timeout(8000),
        cache: 'no-store',
      });
      const data = (await response.json()) as Record<string, any>;
      const mt5 = (data?.mt5 ?? {}) as Record<string, any>;
      const connected = Boolean(data?.connected);
      setTone(connected ? (mt5?.mode === 'demo' ? 'ok' : 'warn') : 'danger');
      setAccount(
        connected
          ? `MT5 ${mt5?.mode ?? data?.mode ?? 'verified'} · ${mt5?.currency ?? ''} ${mt5?.equity ?? '—'} equity`
          : String(mt5?.error ?? data?.error ?? 'Terminal unavailable'),
      );
    } catch (error) {
      setTone('danger');
      setAccount(error instanceof Error ? error.message : 'Core unavailable');
    }
  }, []);

  useEffect(() => {
    void refreshAccount();
    const timer = window.setInterval(() => void refreshAccount(), 20000);
    return () => window.clearInterval(timer);
  }, [refreshAccount]);

  return (
    <section className="market-desk-frame" aria-label="Market desk">
      <div className="market-desk-frame__bar">
        <span className={`market-desk-frame__dot market-desk-frame__dot--${tone}`} aria-hidden="true" />
        <span className="market-desk-frame__account" title={account}>{account}</span>
        <span className="market-desk-frame__note">
          Paper, demo and live policy on one surface. Quotes and candles come from the desk itself. Every session needs review before it runs.
        </span>
        <div className="market-desk-frame__actions">
          <button
            type="button"
            className="ops-btn ops-btn--tiny"
            onClick={() => {
              setLoadError(false);
              setNonce((value) => value + 1);
              void refreshAccount();
            }}
          >
            Reload desk
          </button>
          <a className="ops-btn ops-btn--tiny" href={src} target="_blank" rel="noreferrer">Open in a window</a>
        </div>
      </div>
      {loadError && (
        <p className="market-desk-frame__error" role="alert">
          The Core market desk did not load. Start Core, then reload the desk.
        </p>
      )}
      <iframe
        key={nonce}
        title="Niblit market desk"
        src={src}
        className="market-desk-frame__frame"
        onLoad={() => setLoadError(false)}
        onError={() => setLoadError(true)}
      />
    </section>
  );
}
