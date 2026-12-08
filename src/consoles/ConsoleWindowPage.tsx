import { useCallback, useEffect, useMemo, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { Link, useParams } from 'react-router-dom';
import { SKILL_MD_FILENAME, skillMirrorParity, skillMirrorParityLabel, skillMirrorRoots } from '../config/skillMirrorParity';
import { toneFor } from '../config/tone';
import './consoles.css';

type ConsoleId = 'bountyforge' | 'governed-mcp' | 'doctor' | 'auth-command';
type PortProbe = { service: string; port: number; reachable: boolean; meaning: string };
type DoctorCheck = { name: string; code: string; status: 'PASS' | 'WARN' | 'FAIL'; detail: string; remediation?: string | null };
type DoctorResult = { exit_code: number | null; allow_workflow_mutations?: boolean; report: { ok?: boolean; status?: string; summary?: { pass: number; warn: number; fail: number; total: number }; checks?: DoctorCheck[]; inference?: { provider?: string; model?: string; embedModel?: string; baseUrl?: string; ollama?: { modelCount?: number; reachable?: boolean } }; config?: Record<string, unknown> } };
type ModelEndpointStatus = { service: string; port: number; reachable: boolean; models: string[]; loaded_models: string[] };
type LocalModelStatus = {
  ollama_11434: ModelEndpointStatus;
  ollama_11435: ModelEndpointStatus;
  niblit_cloud_llamacpp: ModelEndpointStatus;
  mcp_edge_reachable: boolean;
  oauth_enabled: boolean;
  oauth_consent_configured: boolean;
  oauth_subject: string;
  oauth_active_access_tokens: number;
  desktop_commander_reachable: boolean;
  policy: {
    registered: boolean;
    principal_enabled: boolean;
    tool_count: number;
    scopes: string[];
    workspaces: string[];
    allowed_roots: string[];
    write_approval_required: boolean;
    shell_execution: boolean;
    admin_approval: boolean;
  };
};

const labels: Record<ConsoleId, { title: string; subtitle: string; kicker: string }> = {
  bountyforge: { title: 'BountyForge Console', subtitle: 'Doctor, model diagnostics and ledger readiness', kicker: 'BUILD SYSTEM' },
  'governed-mcp': { title: 'Niblit Governed MCP', subtitle: 'Core-owned identity, capability discovery and inference routing', kicker: 'GOVERNED TOOL PLANE' },
  doctor: { title: 'Niblit Doctor', subtitle: 'Runtime and structural health across the local AIOS', kicker: 'SYSTEM DIAGNOSTICS' },
  'auth-command': { title: 'Auth, Reconnection & Command', subtitle: 'Connection state and Core-governed command entry', kicker: 'OPERATOR CONTROL' },
};

const serviceOrder = [8801, 8791, 8792, 8793, 8794, 8795, 8796, 8797, 8100, 8214, 5173, 8080, 8769, 8879, 5432, 6333, 6432, 7233, 11434, 11435, 22346];

export default function ConsoleWindowPage() {
  const { consoleId: rawId } = useParams();
  const valid = ['bountyforge', 'governed-mcp', 'doctor', 'auth-command'].includes(rawId ?? '');
  const id = (valid ? rawId : 'doctor') as ConsoleId;
  const meta = labels[id];
  const [ports, setPorts] = useState<PortProbe[]>([]);
  const [doctor, setDoctor] = useState<DoctorResult | null>(null);
  const [localModels, setLocalModels] = useState<LocalModelStatus | null>(null);
  const [mcpAction, setMcpAction] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [checkedAt, setCheckedAt] = useState<string | null>(null);

  const orderedPorts = useMemo(
    () => [...ports].sort((a, b) => serviceOrder.indexOf(a.port) - serviceOrder.indexOf(b.port)),
    [ports],
  );

  const refresh = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const [result, modelStatus] = await Promise.all([
        invoke<PortProbe[]>('probe_niblit_services'),
        invoke<LocalModelStatus>('probe_local_model_status'),
      ]);
      setPorts(result);
      setLocalModels(modelStatus);
      setCheckedAt(new Date().toLocaleTimeString());
    } catch {
      setError('Loopback diagnostics require the Niblit Tauri desktop runtime.');
    } finally {
      setBusy(false);
    }
  }, []);

  const startLocalMcp = useCallback(async () => {
    setBusy(true);
    setError('');
    setMcpAction('');
    try {
      const result = await invoke<string>('start_local_model_mcp');
      setMcpAction(result || 'Local Model MCP start command completed.');
      const modelStatus = await invoke<LocalModelStatus>('probe_local_model_status');
      setLocalModels(modelStatus);
      const serviceStatus = await invoke<PortProbe[]>('probe_niblit_services');
      setPorts(serviceStatus);
      setCheckedAt(new Date().toLocaleTimeString());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }, []);

  const runDoctor = useCallback(async () => {
    setBusy(true);
    setError('');
    try {
      const result = await invoke<DoctorResult>('run_bountyforge_doctor');
      setDoctor(result);
      setCheckedAt(new Date().toLocaleTimeString());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void refresh(); }, [refresh]);

  const mutationsLocked = doctor ? doctor.allow_workflow_mutations !== true : true;
  const observedSkills = doctor?.report.checks?.find((check) => check.name === 'skills')?.detail ?? 'not reported by this run';
  const parityLabel = skillMirrorParityLabel();
  const core = ports.find((p) => p.port === 8801);
  const cloud = ports.find((p) => p.port === 8791);
  const gateway = ports.find((p) => p.port === 8794);

  return (
    <main className="n-console">
      <header className="n-console-topbar">
        <div className="n-console-brand"><span className="n-console-brand-mark">N</span><span>NIBLIT <small>CONTROL ROOM</small></span></div>
        <div className="n-console-topbar-right"><span className="n-console-live-dot" /> LOCAL DEVICE · D:</div>
      </header>
      <div className="n-console-window-head">
        <div>
          <span className="n-console-kicker">{meta.kicker}</span>
          <h1>{meta.title}</h1>
          <p>{meta.subtitle}</p>
        </div>
        <div className="n-console-window-actions">
          <button type="button" className="n-console-secondary-button" onClick={() => void refresh()} disabled={busy}>Refresh</button>
          {(id === 'bountyforge' || id === 'doctor') && <button type="button" className="n-console-primary" onClick={() => void runDoctor()} disabled={busy}>{busy ? 'Checking…' : 'Run bfg doctor'}</button>}
        </div>
      </div>

      <div className="n-console-status-strip">
        <span><i className={`tone-${toneFor(core?.reachable ? 'LISTENING' : 'UNREACHABLE')}`} /> CORE {core?.reachable ? 'LISTENING' : 'UNREACHABLE'}</span>
        <span><i className={`tone-${toneFor(cloud?.reachable ? 'LISTENING' : 'UNREACHABLE')}`} /> CLOUD {cloud?.reachable ? 'LISTENING' : 'UNREACHABLE'}</span>
        <span><i className={`tone-${toneFor(gateway?.reachable ? 'LISTENING' : 'UNREACHABLE')}`} /> MCP {gateway?.reachable ? 'LISTENING' : 'UNREACHABLE'}</span>
        <span className="n-console-status-time">{checkedAt ? `Checked ${checkedAt}` : 'Not yet checked'}</span>
      </div>

      {error && <div className="n-console-error" role="alert">{error}</div>}

      {id === 'bountyforge' && (
        <section className="n-console-content">
          <div className="n-console-section-head"><div><span className="n-console-kicker">READ-ONLY DIAGNOSTIC CONTRACT</span><h2>BountyForge doctor</h2></div><span className={`n-console-chip tone-${mutationsLocked ? 'good' : 'warn'}`}>{mutationsLocked ? 'BOUNTYFORGE_ALLOW_WORKFLOW_MUTATIONS=0 · READ ONLY' : 'BOUNTYFORGE_ALLOW_WORKFLOW_MUTATIONS NOT DECLARED AS 0'}</span></div>
          {doctor?.report.summary && <div className="n-console-metrics">
            <Metric label="Passed" value={doctor.report.summary.pass} tone="good" />
            <Metric label="Warnings" value={doctor.report.summary.warn} tone="warn" />
            <Metric label="Failures" value={doctor.report.summary.fail} tone="bad" />
            <Metric label="Checks" value={doctor.report.summary.total} />
          </div>}
          <DoctorChecks checks={doctor?.report.checks ?? []} />
          {doctor?.report.inference && <div className="n-console-grid-mini">
            <Info label="Model provider" value={doctor.report.inference.provider ?? 'not reported'} />
            <Info label="Chat model" value={doctor.report.inference.model ?? 'not reported'} />
            <Info label="Embedding model" value={doctor.report.inference.embedModel ?? 'not reported'} />
            <Info label="Local model endpoint" value={doctor.report.inference.baseUrl ?? 'not reported'} />
          </div>}
          <div className="n-console-callout"><strong>Skill-mirror parity · {parityLabel}</strong><p>DECLARED (source configuration, {skillMirrorParity.source}): {parityLabel}. OBSERVED (this run): {observedSkills}. Counts cover only {SKILL_MD_FILENAME} under the four live mirrors, the same roots and file rule the measure_skill_mirror_parity command measures. The declaration is source configuration, not proof of a live registry.</p><code>{skillMirrorRoots.map((entry) => entry.root).join(' · ')}</code></div>
          <div className="n-console-callout"><strong>Cloud structural diagnostics</strong><p>Cloud owns the GGUF body-floor validator, capability manifest, doctor-probe summarizer and derivative-key classifier. The helper source is present; this console has not run a live GGUF file-structure audit or hash verification.</p><code>24 + tensor_count × 24 + metadata_field_count × 13</code></div>
          <p className="n-console-muted">External bounty-source probes are disabled. BountyForge reported local model and ledger checks; its ledger database was not opened or modified.</p>
        </section>
      )}

      {id === 'governed-mcp' && (
        <section className="n-console-content">
          <div className="n-console-section-head"><div><span className="n-console-kicker">FREEBUFF SOURCE PROFILE</span><h2>Capability discovery</h2></div><span className="n-console-chip">CORE AUTHORITY</span></div>
          <div className="n-console-metrics">
            <Metric label="Declared tools" value="22" />
            <Metric label="Profile" value="freebuff.agent" />
            <Metric label="Gateway port" value="8794" />
          </div>
          <div className="n-console-callout"><strong>Source profile verified</strong><p>The checked-in profile declares 22 tools, including Core-owned GGUF inference and position-free account telemetry. This is source configuration, not proof of the live gateway registry.</p></div>
          <div className="n-console-grid-mini">
            <Info label="Principal" value="freebuff.agent" />
            <Info label="Default workspace" value="planning" />
            <Info label="Allowed roots" value="Core · Cloud · Lean · Gemini" />
            <Info label="Desktop tools" value="Not included in this profile" />
            <Info label="Transports" value="stdio · streamable HTTP" />
            <Info label="Declared tool count" value="22 in source configuration" />
            <Info label="Core → Cloud" value={core?.reachable && cloud?.reachable ? 'Both listeners reachable' : 'One or more listeners unavailable'} />
            <Info label="Gateway listener" value={gateway?.reachable ? 'TCP listener reachable' : 'Not reachable'} />
            <Info label="Authenticated discovery" value="Pending secure host token provisioning and approved gateway restart" />
            <Info label="Inference execution" value="Not invoked by this diagnostic" />
          </div>
        </section>
      )}

      {id === 'doctor' && (
        <section className="n-console-content">
          <div className="n-console-section-head"><div><span className="n-console-kicker">LOCAL LOOPBACK CHECKS</span><h2>Service diagnostics</h2></div><span className="n-console-chip">TCP ONLY</span></div>
          <p className="n-console-muted">These probes confirm whether a loopback TCP listener accepts a connection. They do not claim application health, authenticated readiness or model inference.</p>
          <div className="n-console-service-list">
            {orderedPorts.map((item) => <div className="n-console-service-row" key={item.port}>
              <span className={`n-console-led tone-${toneFor(item.reachable ? 'LISTENING' : 'OFFLINE')}`} />
              <strong>{item.service}</strong><code>127.0.0.1:{item.port}</code>
              <span className={`n-console-state tone-${toneFor(item.reachable ? 'LISTENING' : 'OFFLINE')}`}>{item.reachable ? 'LISTENING' : 'OFFLINE'}</span>
            </div>)}
          </div>
          {doctor?.report.summary && <><div className="n-console-section-head n-console-subhead"><div><span className="n-console-kicker">BOUNTYFORGE SUBSYSTEM</span><h2>Doctor report</h2></div></div><DoctorChecks checks={doctor.report.checks ?? []} /></>}
        </section>
      )}

      {id === 'auth-command' && (
        <section className="n-console-content">
          <div className="n-console-section-head"><div><span className="n-console-kicker">IDENTITY & RECONNECTION</span><h2>Operator readiness</h2></div><span className="n-console-chip">NO SECRET DISPLAY</span></div>
          <div className="n-console-grid-mini">
            <Info label="Core connection" value={core?.reachable ? 'Loopback listener reachable' : 'Unavailable'} />
            <Info label="MCP gateway" value={gateway?.reachable ? 'Loopback listener reachable' : 'Unavailable'} />
            <Info label="External token" value="Not inspected in this session" />
            <Info label="Authenticated MCP session" value="Not verified; host provisioning and approved restart remain gated" />
          </div>
          <div className="n-console-callout"><strong>Commands remain Core-governed</strong><p>This console does not execute arbitrary shell commands, store tokens in browser storage or self-approve mutations. Use the existing Core command workspace for scoped proposals and approvals.</p><Link className="n-console-primary n-console-link-button" to="/commands">Open Core command workspace ↗</Link></div>
        </section>
      )}

      <section className="n-console-local-model">
        <div className="n-console-section-head">
          <div><span className="n-console-kicker">LOCAL MODEL ACCESS</span><h2>Ollama + llama.cpp agent connections</h2></div>
          <div className="n-console-window-actions">
            <button type="button" className="n-console-secondary-button" onClick={() => void refresh()} disabled={busy}>Refresh models</button>
            <button type="button" className="n-console-primary" onClick={() => void startLocalMcp()} disabled={busy || Boolean(localModels?.mcp_edge_reachable)}>{busy ? 'Working…' : localModels?.mcp_edge_reachable ? 'MCP listening' : 'Start Local MCP'}</button>
          </div>
        </div>
        <div className="n-console-metrics">
          <Metric label="Ollama 11435" value={localModels?.ollama_11435.reachable ? localModels.ollama_11435.models.length + ' models' : 'offline'} tone={localModels?.ollama_11435.reachable ? 'good' : 'warn'} />
          <Metric label="Ollama loaded" value={localModels?.ollama_11435.loaded_models.length ?? '—'} />
          <Metric label="Cloud / llama.cpp" value={localModels?.niblit_cloud_llamacpp.reachable ? localModels.niblit_cloud_llamacpp.models.length + ' models' : 'offline'} tone={localModels?.niblit_cloud_llamacpp.reachable ? 'good' : 'warn'} />
          <Metric label="Local MCP" value={localModels?.mcp_edge_reachable ? 'LISTENING' : 'OFFLINE'} tone={localModels?.mcp_edge_reachable ? 'good' : 'warn'} />
        </div>
        <div className="n-console-grid-mini">
          <Info label="Core identity" value={localModels?.policy.registered ? (localModels.policy.principal_enabled ? 'localmodel.agent · enabled' : 'localmodel.agent · disabled') : 'Profile not registered'} />
          <Info label="Governed tool surface" value={localModels?.policy.tool_count ? localModels.policy.tool_count + ' curated tools' : 'Not available'} />
          <Info label="Ollama endpoint A · 11434" value={localModels?.ollama_11434.reachable ? localModels.ollama_11434.models.join(' · ') || 'No models installed' : 'Offline'} />
          <Info label="Ollama models · 11435" value={localModels?.ollama_11435.models.join(' · ') || 'No model inventory'} />
          <Info label="Loaded Ollama sessions" value={localModels?.ollama_11435.loaded_models.join(' · ') || 'No active model reported by /api/ps'} />
          <Info label="llama.cpp models" value={localModels?.niblit_cloud_llamacpp.models.join(' · ') || 'No model inventory'} />
          <Info label="MCP OAuth" value={localModels?.oauth_enabled ? (localModels.oauth_consent_configured ? 'Enabled · operator consent configured' : 'Enabled · consent setup pending') : 'Not configured'} />
          <Info label="OAuth subject / sessions" value={localModels?.oauth_subject ? localModels.oauth_subject + ' · ' + localModels.oauth_active_access_tokens + ' active' : 'No authenticated client session'} />
          <Info label="Granted Core scopes" value={localModels?.policy.scopes.join(' · ') || 'Not available'} />
          <Info label="Workspaces" value={localModels?.policy.workspaces.join(' · ') || 'Not available'} />
          <Info label="Create / write / edit" value={localModels?.policy.write_approval_required ? 'desktop_write_file · one-time Core approval required' : 'Not enabled'} />
          <Info label="Shell / execution" value={localModels?.policy.shell_execution ? 'Profile includes command execution' : 'Not exposed to local models'} />
          <Info label="Approve / administer" value={localModels?.policy.admin_approval ? 'Operator scope present' : 'Not granted to model agents'} />
          <Info label="Workspace roots" value={localModels?.policy.allowed_roots.join(' · ') || 'Not available'} />
          <Info label="Desktop Commander" value={localModels?.desktop_commander_reachable ? 'Observation service reachable' : 'Direct NDC service offline; Core desktop tools remain available'} />
          <Info label="NDC model permissions" value="Observation-only profile · ceiling 0 · Core handles file mutations" />
        </div>
        <div className="n-console-callout">
          <strong>Permission control and connection</strong>
          <p>Local model sessions share the Core profile across Ollama and Niblit Cloud/llama.cpp. Core owns scopes, workspace roots and audit. File writes require a single-use Core approval bound to the exact action; shell execution, broker tools and self-approval are excluded. Desktop Commander has a separate observation-only profile.</p>
          <div className="n-console-local-actions">
            <Link className="n-console-primary n-console-link-button" to="/chat">Open Core Chat approvals</Link>
            {localModels?.desktop_commander_reachable
              ? <a className="n-console-secondary" href="http://127.0.0.1:8796/" target="_blank" rel="noreferrer">Open Desktop Commander</a>
              : <span className="n-console-muted">Desktop Commander console: 127.0.0.1:8796 (dependencies pending)</span>}
          </div>
          {mcpAction && <p className="n-console-notice">{mcpAction}</p>}
        </div>
      </section>

      <footer className="n-console-footer"><span>NIBLIT · GOVERNED LOCAL CONSOLE</span><span>Paper default · no order dispatch · no protected-position enumeration</span></footer>
    </main>
  );
}

function Metric({ label, value, tone }: { label: string; value: string | number; tone?: string }) {
  return <div className={`n-console-metric ${tone ? `tone-${toneFor(tone)}` : ''}`}><span>{label}</span><strong>{value}</strong></div>;
}

function Info({ label, value }: { label: string; value: string }) {
  return <div className="n-console-info"><span>{label}</span><strong>{value}</strong></div>;
}

function DoctorChecks({ checks }: { checks: DoctorCheck[] }) {
  if (!checks.length) return <div className="n-console-empty">No doctor report loaded yet.</div>;
  return <div className="n-console-checks">{checks.map((check) => <article className="n-console-check" key={check.code + check.name}>
    <span className={`n-console-check-status tone-${toneFor(check.status)}`}>{check.status}</span>
    <div><strong>{check.name}</strong><p>{check.detail}</p>{check.remediation && <small>{check.remediation}</small>}</div>
  </article>)}</div>;
}
