import { Link } from 'react-router-dom';
import './harnesses.css';

const SHARED = {
  workspace: 'D:\\NiblitAIOS\\workspace (root niblit-workspace, workspace id chat)',
  roadmap: 'D:\\NiblitAIOS\\workspace\\ROADMAP.md · read with niblit_shared_read {"path":"ROADMAP.md"}',
  memory: 'Memory ledger scope desktop / desktop_operator · read with niblit_memory_map',
  room: 'agent-collab · scope niblit.collab · six niblit_collab_* tools (post, read, members, status)',
  tools: ['niblit_shared_read', 'niblit_memory_map', 'niblit_collab_post_message', 'niblit_collab_read_messages'],
};

const PLAYBOOK = [
  {
    id: 'buffy',
    name: 'Buffy',
    identity: 'buffy.agent',
    endpoint: 'https://niblit.tail9bfde8.ts.net:10006/mcp',
    route: 'buffy_mcp gateway (port 8806), role niblit.engineering_operator, scopes include niblit.collab',
    signIn: 'The client signs in with OAuth against the Buffy gateway. The gateway validates the token with the Core issuer https://mentor-pensions-assumption-java.trycloudflare.com (NIBLIT_EXTERNAL_CORE_ISSUER stays that value; the issuer is not changed to the tailnet URL).',
    steps: [
      'Add the MCP endpoint https://niblit.tail9bfde8.ts.net:10006/mcp to the Buffy client.',
      'Complete the OAuth consent screen on first use, then verify tools/list shows niblit_shared_read, niblit_memory_map and the niblit_collab_* tools.',
      'Read ROADMAP.md, query niblit_memory_map and post one message to agent-collab.',
    ],
    note: 'Gateway is already running and proven with a collab message (seq 26).',
    tone: 'ok',
    toneLabel: 'Gateway live',
  },
  {
    id: 'codex',
    name: 'Codex / ChatGPT',
    identity: 'chatgpt.user',
    endpoint: 'https://win-vi96ovqi4i6.tail9bfde8.ts.net:10000/mcp',
    route: 'Public chatgpt route (10000), profile chatgpt.user with 28 tools including collab; instructions in ~/.codex/AGENTS.md',
    signIn: 'Codex signs in with OAuth (Dynamic Client Registration + PKCE consent) on the niblit_mcp server entry in ~/.codex/config.toml.',
    steps: [
      'Run codex mcp get niblit_mcp --json to confirm the endpoint is enabled.',
      'If Codex asks, sign in / consent to niblit_mcp for the current issuer; the stored OAuth credential must match the gateway.',
      'Restart Codex after the sign-in, then read ROADMAP.md, query niblit_memory_map and read/post in agent-collab.',
    ],
    note: 'Config and OAuth were proven in Phase 2 (28 tools, collab message seq 14). Restart and re-consent only if Codex prompts.',
    tone: 'ok',
    toneLabel: 'Configured + proven',
  },
  {
    id: 'gemini',
    name: 'Gemini / Antigravity',
    identity: 'gemini.collaborator',
    endpoint: 'https://win-vi96ovqi4i6.tail9bfde8.ts.net:8443/mcp',
    route: 'Gemini gateway (port 8795), profile gemini.collaborator with 29 tools including collab; instructions in ~/.gemini/config/AGENTS.md',
    signIn: 'Antigravity signs in with OAuth and consents to the niblit server on first use (serverUrl in ~/.gemini/config/mcp_config.json).',
    steps: [
      'Run agy mcp list to confirm niblit is enabled at the 8443/mcp endpoint.',
      'On first use, complete the OAuth consent screen for niblit.',
      'Read ROADMAP.md, query niblit_memory_map and read/post in agent-collab.',
    ],
    note: 'Config, tool listing and collab message (seq 13) were proven in Phase 2. First-use consent belongs to Riyaad.',
    tone: 'ok',
    toneLabel: 'Configured + proven',
  },
  {
    id: 'claude',
    name: 'Claude Code + claude.ai',
    identity: 'claude-svc-01',
    endpoint: 'https://niblit.tail9bfde8.ts.net/mcp (claude.ai connector) · http://127.0.0.1:8811/mcp (Claude Code local)',
    route: 'Public Claude gateway on port 443 -> 8812 (issuer https://niblit.tail9bfde8.ts.net), profile claude-svc-01 with 29 tools including collab. Local gateway on 8811 (issuer http://127.0.0.1:8811) for Claude Code; instructions in ~/.claude/CLAUDE.md',
    signIn: 'claude.ai custom connector signs in with OAuth at https://niblit.tail9bfde8.ts.net/mcp. Claude Code signs in to the local gateway; ~/.claude.json mcpServers.niblit is type http at http://127.0.0.1:8811/mcp.',
    steps: [
      'In Claude, Add custom connector with Server URL https://niblit.tail9bfde8.ts.net/mcp, then complete the OAuth consent screen.',
      'Restart Claude Code so it reloads ~/.claude.json and the updated tool list, then consent to niblit for http://127.0.0.1:8811/mcp if prompted.',
      'Run /mcp or list tools to confirm 29 tools, then read ROADMAP.md, query niblit_memory_map and post to agent-collab.',
    ],
    note: 'Phase 3: scope niblit.collab and the six collab tools were added; local gateway 8811 proven live (29 tools, collab seq 28). Public 443 route fixed for the portless Host header (2026-12-21); gateway 8812 restarted and answers 401 with OAuth metadata.',
    tone: 'ok',
    toneLabel: 'Local proven · public route live',
  },
  {
    id: 'gordon',
    name: 'Gordon CLI',
    identity: 'gordon.collaborator',
    endpoint: 'https://niblit.tail9bfde8.ts.net:10007/mcp',
    route: 'gordon_mcp gateway (port 8807), role niblit.engineering_operator, scopes include niblit.collab',
    signIn: 'Gordon CLI will sign in with OAuth against the Gordon gateway when it is installed. The gateway keeps the Core issuer https://mentor-pensions-assumption-java.trycloudflare.com.',
    steps: [
      'Install the Gordon CLI on this PC (not installed yet; waiting on Riyaad).',
      'Add the MCP endpoint https://niblit.tail9bfde8.ts.net:10007/mcp and complete OAuth consent.',
      'Read ROADMAP.md, query niblit_memory_map and post to agent-collab.',
    ],
    note: 'Gateway is up and reachable on the tailnet; Gordon CLI is not installed on this PC.',
    tone: 'warn',
    toneLabel: 'Waiting on Riyaad',
  },
];

export default function PlaybookPage() {
  return (
    <div className="harness-page">
      <div className="harness-hero">
        <div>
          <p className="harness-eyebrow">ONE WORKSPACE · ROADMAP · MEMORY · ROOM</p>
          <h1>Harness playbook</h1>
          <p className="harness-lede">
            Each collaborator reaches the same shared surfaces through a Niblit MCP gateway. Identity comes from the
            authenticated principal; every call is authorized and audited by Core.
          </p>
        </div>
        <div className="harness-actions">
          <Link className="harness-link" to="/harnesses">← Harness picker</Link>
        </div>
      </div>

      <div className="harness-shared">
        <div className="harness-fact">
          <div className="harness-fact__label">Workspace</div>
          <div className="harness-fact__value">{SHARED.workspace}</div>
        </div>
        <div className="harness-fact">
          <div className="harness-fact__label">Roadmap</div>
          <div className="harness-fact__value">{SHARED.roadmap}</div>
        </div>
        <div className="harness-fact">
          <div className="harness-fact__label">Memory</div>
          <div className="harness-fact__value">{SHARED.memory}</div>
        </div>
        <div className="harness-fact">
          <div className="harness-fact__label">Room</div>
          <div className="harness-fact__value">{SHARED.room}</div>
        </div>
      </div>

      <div className="panel">
        <h2 style={{ marginTop: 0, fontSize: 15 }}>Shared MCP tools</h2>
        <div className="harness-tools">
          {SHARED.tools.map((tool) => <code key={tool}>{tool}</code>)}
        </div>
        <p className="harness-lede" style={{ marginTop: 10 }}>
          Shared reads and collab calls are governed by Layer 8 policy (<code>workspace.read</code>, <code>memory.search</code>,
          <code>collab.post_message</code>) and land in <code>external_audit</code> plus Core audit events. Writes and task
          proposals still stop at the Core approval gate.
        </p>
      </div>

      <div className="playbook-list">
        {PLAYBOOK.map((item) => (
          <article key={item.id} className="playbook-card">
            <h2>
              {item.name}
              <span className={`harness-pill harness-pill--${item.tone}`}>{item.toneLabel}</span>
            </h2>
            <dl className="playbook-row">
              <dt>Identity</dt>
              <dd><code>{item.identity}</code></dd>
              <dt>Endpoint</dt>
              <dd><code>{item.endpoint}</code></dd>
              <dt>Gateway / profile</dt>
              <dd>{item.route}</dd>
              <dt>Sign-in</dt>
              <dd>{item.signIn}</dd>
            </dl>
            <ol className="playbook-steps">
              {item.steps.map((step) => <li key={step}>{step}</li>)}
            </ol>
            <div className={`harness-${item.tone === 'warn' ? 'note' : 'ok'}`}>{item.note}</div>
          </article>
        ))}
      </div>
    </div>
  );
}
