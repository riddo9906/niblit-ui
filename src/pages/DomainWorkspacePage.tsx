import { useEffect, useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import WorkspaceIcon from '../components/workspaces/WorkspaceIcon';
import GuffCouncilPanel from '../components/GuffCouncilPanel';
import { fetchWorkspaces, type WorkspaceDefinition } from '../services/workspaceApi';
import { apiUrl } from '../config/api';
import { cn } from '../lib/utils';

/**
 * Domain workspace entry point (Learning, Business, Planning, Construction,
 * Code, Creativity).
 *
 * It presents the domain and the *shared* governed capabilities relevant to it,
 * then hands the request to Chat, which owns planning, permission evaluation,
 * execution and verification. It does not claim a private toolset: the tools
 * listed are Core's registered capabilities, and each is callable from Chat and
 * Command with identical policy.
 */

interface ToolRecord {
  name: string;
  description: string;
  category: string;
  risk_class: string;
  side_effect_level: string;
  requires_authorization: boolean;
  available: boolean;
}

function tokens(workspace: WorkspaceDefinition): string[] {
  const source = [workspace.name, workspace.category, ...workspace.capabilities].join(' ').toLowerCase();
  return source.split(/[^a-z0-9]+/).filter((token) => token.length > 2);
}

export default function DomainWorkspacePage() {
  const { id } = useParams();
  const [workspace, setWorkspace] = useState<WorkspaceDefinition | null>(null);
  const [tools, setTools] = useState<ToolRecord[]>([]);
  const [catalogState, setCatalogState] = useState('loading');
  const [error, setError] = useState('');
  const [prompt, setPrompt] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    fetchWorkspaces(controller.signal)
      .then((snapshot) => {
        const found = snapshot.workspaces.find((item) => item.id === id) ?? null;
        setWorkspace(found);
        if (!found) setError(`No registered workspace has id "${id}".`);
      })
      .catch((cause: Error) => setError(cause.message));
    return () => controller.abort();
  }, [id]);

  useEffect(() => {
    const controller = new AbortController();
    fetch(apiUrl('/api/agent/tools'), { signal: controller.signal })
      .then((response) => response.json())
      .then((payload) => {
        setTools(Array.isArray(payload?.tools) ? payload.tools : []);
        if (payload?.registry_ready === false) {
          setCatalogState('registry initialises on the first governed agent request');
        } else {
          setCatalogState('live');
        }
      })
      .catch(() => { if (!controller.signal.aborted) setCatalogState('unavailable'); });
    return () => controller.abort();
  }, []);

  const relevant = useMemo(() => {
    if (!workspace) return [];
    const wanted = tokens(workspace);
    const scored = tools.map((tool) => {
      const haystack = `${tool.name} ${tool.category} ${tool.description}`.toLowerCase();
      const score = wanted.reduce((total, token) => total + (haystack.includes(token) ? 1 : 0), 0);
      return { tool, score };
    }).filter((entry) => entry.score > 0)
      .sort((a, b) => b.score - a.score || a.tool.name.localeCompare(b.tool.name));
    return scored.slice(0, 12).map((entry) => entry.tool);
  }, [tools, workspace]);

  if (error && !workspace) {
    return (
      <div className="domain-page">
        <div className="search-error" role="alert">{error}</div>
        <Link to="/" className="insp-link">← Back to the Niblit desktop</Link>
      </div>
    );
  }
  if (!workspace) return <div className="domain-page"><p className="muted">Resolving workspace…</p></div>;

  return (
    <div className="domain-page">
      <header className="domain-head">
        <span className="domain-head__icon"><WorkspaceIcon icon={workspace.icon} size={34} /></span>
        <div>
          <p className="launcher__eyebrow">{workspace.category.toUpperCase()}</p>
          <h1>{workspace.name}</h1>
          <p>{workspace.description}</p>
        </div>
        <span className={cn('launcher-tile__status', `launcher-tile__status--${workspace.availability}`)}
              title={workspace.detail}>
          <span className="launcher-tile__dot" aria-hidden="true" />
          {workspace.availability}
        </span>
      </header>

      <p className="domain-note">
        This workspace uses Niblit's shared architecture: Core orchestration, the same capability registry,
        the same policy engine and authorised memory. There is no separate execution path for this domain.
      </p>

      <section className="panel domain-capabilities">
        <h2>Declared capabilities</h2>
        <div className="domain-chips">
          {workspace.capabilities.map((capability) => <code key={capability}>{capability}</code>)}
        </div>
        <p className="muted">
          Required permissions: {workspace.required_permissions.length > 0
            ? workspace.required_permissions.join(', ')
            : 'none declared'} · status reason: {workspace.detail}
        </p>
      </section>

      <section className="panel">
        <div className="section-toolbar">
          <div>
            <h2>Relevant governed tools</h2>
            <small>Catalogue state: {catalogState}</small>
          </div>
          <div className="toolbar-actions">
            <Link to="/commands">Open full Command workspace</Link>
            <Link to="/">All workspaces</Link>
          </div>
        </div>
        {relevant.length === 0 ? (
          <p className="muted">
            No registered capability matched this domain's declared capabilities yet. Core still serves the
            general assistant, research and file tools from Chat.
          </p>
        ) : (
          <ul className="domain-tools">
            {relevant.map((tool) => (
              <li key={tool.name}>
                <div className="domain-tool__head">
                  <code>{tool.name}</code>
                  <span className={`search-badge search-badge--${tool.available ? 'ok' : 'bad'}`}>
                    {tool.available ? 'available' : 'unavailable'}
                  </span>
                  <span className="search-badge search-badge--neutral">{tool.risk_class} risk</span>
                  {tool.requires_authorization && (
                    <span className="search-badge search-badge--warn">approval required</span>
                  )}
                </div>
                <p>{tool.description}</p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {(workspace.id === 'code' || workspace.id === 'planning' || workspace.id === 'architecture') && (
        <GuffCouncilPanel />
      )}

      <section className="panel domain-ask">
        <h2>Work in this workspace</h2>
        <p>
          Chat is the interface to this domain: it selects from the registered capabilities above, asks for
          approval where policy requires it, executes and returns the verified result.
        </p>
        <form onSubmit={(event) => { event.preventDefault(); }}>
          <textarea
            aria-label={`Ask Niblit from the ${workspace.name} workspace`}
            rows={3}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={`Describe a ${workspace.name.toLowerCase()} task…`}
          />
          <div className="domain-ask__actions">
            <Link
              className="domain-ask__button"
              to={`/chat?prompt=${encodeURIComponent(`[${workspace.name} workspace] ${prompt}`)}`}
              aria-disabled={!prompt.trim()}
              onClick={(event) => { if (!prompt.trim()) event.preventDefault(); }}
            >
              Open in Chat
            </Link>
            <Link to={`/search?q=${encodeURIComponent(prompt || workspace.name)}`}>Search sources</Link>
          </div>
        </form>
      </section>
    </div>
  );
}
