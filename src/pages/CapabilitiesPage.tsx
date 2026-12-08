import { useCallback, useState } from 'react';
import { capabilitiesApi, type SkillRecord } from '../services/capabilitiesApi';
import { useResource } from '../lib/useResource';
import { EmptyState, SectionHeader } from '../components/ui/States';
import { StatusDot } from '../components/ui/StatusDot';

/**
 * Capabilities & Integrations.
 *
 * MCP servers, executable tools and versioned skills are three views of one
 * registry. Every control calls Core; nothing here is a decorative toggle. A
 * disabled server is unpublished from the governed loop at runtime, and the
 * permissions tab shows the resolver's own approve/deny decision.
 */

type Tab = 'servers' | 'tools' | 'skills' | 'permissions' | 'activity';

const TABS: Tab[] = ['servers', 'tools', 'skills', 'permissions', 'activity'];
const WORKSPACES = ['chat', 'command', 'code', 'architecture', 'research', 'planning', 'market'];

/** Deep links such as /capabilities?tab=skills open that section directly. */
function initialTab(): Tab {
  const requested = new URLSearchParams(window.location.search).get('tab');
  return TABS.includes(requested as Tab) ? (requested as Tab) : 'servers';
}

export default function CapabilitiesPage() {
  const [tab, setTab] = useState<Tab>(initialTab);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [workspace, setWorkspace] = useState('chat');
  const [skill, setSkill] = useState<SkillRecord | null>(null);
  const [busy, setBusy] = useState(false);

  const registry = useResource(() => capabilitiesApi.registry(), { intervalMs: 20000 });
  const resolution = useResource(() => capabilitiesApi.resolve(workspace), {
    intervalMs: 20000,
    enabled: tab === 'permissions',
  });

  const act = useCallback(
    async (label: string, work: () => Promise<unknown>) => {
      setBusy(true);
      setFeedback({ kind: 'ok', text: `${label}…` });
      try {
        const result = await work();
        setFeedback({ kind: 'ok', text: `${label}: ${summarise(result)}` });
        registry.reload();
        resolution.reload();
      } catch (exc) {
        setFeedback({ kind: 'error', text: `${label} failed — ${exc instanceof Error ? exc.message : String(exc)}` });
      } finally {
        setBusy(false);
      }
    },
    [registry, resolution],
  );

  const data = registry.data;
  const counts = data?.counts;

  const tabs: Array<{ id: Tab; label: string; meta?: string }> = [
    { id: 'servers', label: 'MCP servers', meta: counts ? `${counts.mcp_servers_healthy}/${counts.mcp_servers} healthy` : undefined },
    { id: 'tools', label: 'Tools', meta: counts ? `${counts.tools}` : undefined },
    { id: 'skills', label: 'Skills', meta: counts ? `${counts.skills}` : undefined },
    { id: 'permissions', label: 'Permissions', meta: resolution.data ? `${resolution.data.approved_count}/${resolution.data.approved_count + resolution.data.denied_count}` : undefined },
    { id: 'activity', label: 'Activity', meta: data ? `${data.activity.length}` : undefined },
  ];

  return (
    <div className="ops-page">
      <header className="ops-header">
        <div>
          <h1 className="ops-title">Capabilities &amp; integrations</h1>
          <p className="ops-sub">
            One governed registry for MCP servers, executable tools and versioned skills. Core validates and executes
            every call; nothing on this page grants a capability by being displayed.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="ops-btn" disabled={busy} onClick={() => void act('Sync registry', () => capabilitiesApi.sync())}>
            Sync registry
          </button>
          <button type="button" className="ops-btn" disabled={busy || registry.loading} onClick={() => registry.reload()}>
            Refresh
          </button>
        </div>
      </header>

      {feedback && (
        <div className={feedback.kind === 'error' ? 'ops-note ops-note--error' : 'ops-note'} role="status">
          {feedback.text}
        </div>
      )}

      <nav className="ops-tabs" aria-label="Capability sections">
        {tabs.map((item) => (
          <button
            key={item.id}
            type="button"
            className={item.id === tab ? 'ops-tab ops-tab--active' : 'ops-tab'}
            onClick={() => setTab(item.id)}
          >
            {item.label}
            {item.meta && <span className="ops-tab__meta">{item.meta}</span>}
          </button>
        ))}
      </nav>

      {registry.error && <EmptyState kind="unavailable" title="Registry unavailable" hint={registry.error} />}
      {!registry.error && !data && <EmptyState kind="loading" title="Reading registry…" />}

      {data && tab === 'servers' && (
        <section className="panel">
          <SectionHeader title="MCP servers" meta={`${data.registry_path}`} />
          {data.servers.length === 0 ? (
            <EmptyState title="No MCP server registered" hint="Add a manifest under config/mcp_servers and sync." />
          ) : (
            <table className="catalogue-table">
              <thead>
                <tr>
                  <th>Server</th>
                  <th>Transport</th>
                  <th>Health</th>
                  <th>Tools</th>
                  <th>Controls</th>
                </tr>
              </thead>
              <tbody>
                {data.servers.map((server) => (
                  <tr key={server.server_id}>
                    <td>
                      <strong>{server.display_name || server.server_id}</strong>
                      <div className="ops-sub">{server.server_id} · v{server.version ?? '?'} · {server.trust_level ?? 'unknown trust'}</div>
                      {server.last_error && <div className="ops-sub">last error: {server.last_error}</div>}
                    </td>
                    <td>
                      {server.transport}
                      <div className="ops-sub">protocol {server.protocol_version ?? 'negotiated'}</div>
                    </td>
                    <td>
                      <StatusDot status={server.health} label={server.health} />
                      <div className="ops-sub">{server.last_checked ?? 'never checked'}</div>
                    </td>
                    <td>
                      <ul style={{ margin: 0, paddingLeft: 16 }}>
                        {server.tools.map((tool) => (
                          <li key={tool.public_name}>
                            {tool.remote_name}
                            <span className="ops-sub"> · {tool.risk_class ?? 'unclassified'}{tool.requires_authorization ? ' · approval' : ''}</span>
                          </li>
                        ))}
                      </ul>
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="ops-btn"
                          disabled={busy}
                          onClick={() =>
                            void act(`${server.enabled ? 'Disable' : 'Enable'} ${server.server_id}`, () =>
                              capabilitiesApi.setServerEnabled(server.server_id, !server.enabled),
                            )
                          }
                        >
                          {server.enabled ? 'Disable' : 'Enable'}
                        </button>
                        <button
                          type="button"
                          className="ops-btn"
                          disabled={busy}
                          onClick={() => void act(`Reconnect ${server.server_id}`, () => capabilitiesApi.reconnectServer(server.server_id))}
                        >
                          Reconnect
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      )}

      {data && tab === 'tools' && (
        <section className="panel">
          <SectionHeader
            title="Registered tools"
            meta={`${counts?.mcp_tools ?? 0} MCP · ${counts?.native_tools ?? 0} native · ${counts?.approval_gated_tools ?? 0} approval-gated`}
          />
          <table className="catalogue-table">
            <thead>
              <tr>
                <th>Tool</th>
                <th>Provider</th>
                <th>Risk</th>
                <th>Workspaces</th>
              </tr>
            </thead>
            <tbody>
              {data.tools.map((tool) => (
                <tr key={tool.tool_id}>
                  <td>
                    <code>{tool.tool_id}</code>
                    {tool.requires_authorization && <div className="ops-sub">requires operator approval</div>}
                  </td>
                  <td>
                    {tool.provider}
                    <div className="ops-sub">{tool.provider_type ?? 'native'} · v{tool.version ?? 'unversioned'}</div>
                  </td>
                  <td>{tool.risk_class ?? 'unclassified'}</td>
                  <td>{tool.allowed_workspaces.length ? tool.allowed_workspaces.join(', ') : 'all'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      {data && tab === 'skills' && (
        <section className="panel">
          <SectionHeader title="Installed skills" meta="instructions are guidance, never permission" />
          <table className="catalogue-table catalogue-table--skills">
            <thead>
              <tr>
                <th>Skill</th>
                <th>Version</th>
                <th>Trust</th>
                <th>Requires</th>
                <th>Instructions</th>
              </tr>
            </thead>
            <tbody>
              {data.skills.map((item) => (
                <tr key={item.skill_id}>
                  <td>
                    <strong>{item.name}</strong>
                    <div className="ops-sub">{item.description}</div>
                  </td>
                  <td>{item.version}</td>
                  <td>{item.trust_state}</td>
                  <td>{item.required_capabilities.length ? item.required_capabilities.join(', ') : '—'}</td>
                  <td>
                    <button
                      type="button"
                      className="ops-btn"
                      onClick={() =>
                        void act(`Load ${item.name}`, async () => {
                          const loaded = await capabilitiesApi.skill(item.skill_id);
                          setSkill(loaded);
                          return { skill_id: loaded.skill_id, version: loaded.version };
                        })
                      }
                    >
                      Preview
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {skill && (
            <details open>
              <summary>{skill.name} · {skill.version} instructions</summary>
              <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{skill.instructions ?? 'unavailable'}</pre>
            </details>
          )}
        </section>
      )}

      {tab === 'permissions' && (
        <section className="panel">
          <SectionHeader title="Effective permissions" meta="computed by Core's resolver, not by the UI" />
          <label>
            Workspace{' '}
            <select value={workspace} onChange={(event) => setWorkspace(event.target.value)}>
              {WORKSPACES.map((id) => (
                <option key={id} value={id}>{id}</option>
              ))}
            </select>
          </label>
          {resolution.error && <EmptyState kind="unavailable" title="Resolver unavailable" hint={resolution.error} />}
          {resolution.data && (
            <>
              <p className="ops-sub">
                Actor {resolution.data.actor_id} · {resolution.data.approved_count} approved · {resolution.data.denied_count} denied
              </p>
              <table className="catalogue-table">
                <thead>
                  <tr>
                    <th>Tool</th>
                    <th>Decision</th>
                    <th>Reason</th>
                  </tr>
                </thead>
                <tbody>
                  {resolution.data.approved.map((tool) => (
                    <tr key={`ok-${tool.tool_id}`}>
                      <td><code>{tool.tool_id}</code></td>
                      <td>approved</td>
                      <td>{tool.permissions.join(', ') || '—'}</td>
                    </tr>
                  ))}
                  {resolution.data.denied.map((tool) => (
                    <tr key={`no-${tool.tool_id}`}>
                      <td><code>{tool.tool_id}</code></td>
                      <td>denied</td>
                      <td>{tool.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </>
          )}
        </section>
      )}

      {data && tab === 'activity' && (
        <section className="panel">
          <SectionHeader title="Execution and registry activity" meta="latest first" />
          <table className="catalogue-table">
            <thead>
              <tr>
                <th>When</th>
                <th>Event</th>
                <th>Subject</th>
                <th>Outcome</th>
              </tr>
            </thead>
            <tbody>
              {data.activity.map((entry) => (
                <tr key={`exec-${entry.id}`}>
                  <td>{entry.recorded_at}</td>
                  <td>tool.execution · {entry.tool_id}</td>
                  <td>{entry.trace_id ?? '—'}</td>
                  <td>{entry.status}{entry.error ? ` — ${entry.error}` : ''}</td>
                </tr>
              ))}
              {data.audit.map((entry, index) => (
                <tr key={`audit-${index}`}>
                  <td>{entry.recorded_at}</td>
                  <td>{entry.event}</td>
                  <td>{entry.subject}</td>
                  <td>{entry.outcome}{entry.detail ? ` — ${entry.detail.slice(0, 120)}` : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </div>
  );
}

function summarise(value: unknown): string {
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    if (Array.isArray(record.published)) return `${record.published.length} tools published`;
    if (typeof record.enabled === 'boolean') return record.enabled ? 'enabled' : 'disabled';
    if (typeof record.connected === 'boolean') return record.connected ? 'connected' : 'not connected';
    if (typeof record.skill_id === 'string') return `loaded ${record.skill_id}`;
  }
  return JSON.stringify(value).slice(0, 200);
}
