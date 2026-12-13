import { useState } from 'react';
import { invoke, isTauri } from '@tauri-apps/api/core';
import McsDesk from '../mcs/McsDesk';

/**
 * Market Cognition System page in the Niblit app.
 *
 * It shows the same desk as the standalone MCS window and restores the symbol
 * and timeframe this desk last asked for. The only action here is opening or
 * focusing that window; the desk itself is read-only.
 */
export default function McsPage() {
  const [notice, setNotice] = useState('');

  async function openWindow() {
    if (!isTauri()) {
      setNotice('The Tauri window API is not available in a browser. The desk stays in this window.');
      return;
    }
    try {
      await invoke<string>('open_mcs_window');
      setNotice('MCS window opened or focused.');
    } catch (reason) {
      setNotice(`The MCS window did not open: ${reason instanceof Error ? reason.message : String(reason)}`);
    }
  }

  return (
    <div className="mcs-page">
      <div className="mcs-page-actions">
        <span>This desk also opens as its own window.</span>
        <button type="button" className="mcs-primary" onClick={() => void openWindow()}>
          Open MCS window ↗
        </button>
      </div>
      {notice && <p className="mcs-notice" role="status">{notice}</p>}
      <McsDesk />
    </div>
  );
}
