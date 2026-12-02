import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Link, useNavigate } from 'react-router-dom';
import './consoles.css';

const consoles = [
  { id: 'bountyforge', title: 'BountyForge', eyebrow: 'BUILD & MODEL DIAGNOSTICS', detail: 'Read-only bfg doctor, model-server readiness and ledger health.' },
  { id: 'governed-mcp', title: 'Governed MCP', eyebrow: 'CORE AUTHORITY & DISCOVERY', detail: 'Source profile, tool declaration count, gateway listener and Core-to-Cloud route.' },
  { id: 'doctor', title: 'System Doctor', eyebrow: 'STRUCTURAL HEALTH', detail: 'Loopback listener diagnostics across Core, Cloud, Lean, MCP and local model services.' },
  { id: 'auth-command', title: 'Auth & Command', eyebrow: 'RECONNECTION & GOVERNED ACTIONS', detail: 'Connection readiness without exposing credentials; command work remains Core-governed.' },
] as const;

export default function ConsoleHubPage() {
  const navigate = useNavigate();
  const [notice, setNotice] = useState('');

  async function openConsole(id: string) {
    try {
      await invoke('open_standalone_console', { consoleId: id });
      setNotice('Standalone Tauri console opened.');
    } catch {
      setNotice('Tauri window API is unavailable here; opening the console in this window.');
      navigate(`/console/${id}`);
    }
  }

  return (
    <section className="n-console-hub">
      <header className="n-console-hero">
        <div>
          <span className="n-console-kicker">NIBLIT CONTROL SURFACES</span>
          <h1>Standalone consoles</h1>
          <p>Four focused workspaces, each opening in its own desktop window. Diagnostics are read-only; authority remains with Niblit Core.</p>
        </div>
        <span className="n-console-hero-mark" aria-hidden="true">N</span>
      </header>
      {notice && <p className="n-console-notice" role="status">{notice}</p>}
      <div className="n-console-grid">
        {consoles.map((item, index) => (
          <article className="n-console-card" key={item.id}>
            <div className="n-console-card-top">
              <span className="n-console-index">0{index + 1}</span>
              <span className="n-console-chip">LOCAL WINDOW</span>
            </div>
            <span className="n-console-kicker">{item.eyebrow}</span>
            <h2>{item.title}</h2>
            <p>{item.detail}</p>
            <div className="n-console-card-actions">
              <button type="button" className="n-console-primary" onClick={() => void openConsole(item.id)}>Open console ↗</button>
              <Link className="n-console-secondary" to={`/console/${item.id}`}>Open here</Link>
            </div>
          </article>
        ))}
      </div>
      <footer className="n-console-footnote">
        <span>Policy</span>
        <p>Paper remains the default. No MT5 position enumeration, order dispatch, token display, service restart or account switching is performed by these consoles.</p>
      </footer>
    </section>
  );
}
