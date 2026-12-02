import { Link } from 'react-router-dom';
import { useResource } from '../lib/useResource';
import { controlPlaneApi } from '../services/controlPlaneApi';
import { fetchRuntimeDoctor } from '../services/doctorApi';
import type { ServiceRecord } from '../services/controlPlaneApi';
import './architecture.css';

function toneFor(value?: string | null): 'ok' | 'warn' | 'bad' | 'muted' {
  const state = String(value || '').toLowerCase();
  if (/ready|healthy|available|verified|ok/.test(state)) return 'ok';
  if (/degraded|warning|partial|pending/.test(state)) return 'warn';
  if (/failed|error|blocked|unavailable|offline|mismatch/.test(state)) return 'bad';
  return 'muted';
}

function StatePill({ value, fallback = 'Not reported' }: { value?: string | null; fallback?: string }) {
  const shown = value || fallback;
  return <span className={`arch-state arch-state--${toneFor(value)}`}>{shown}</span>;
}

function LayerCard({ index, title, owner, description, facts, links, tone = 'muted' }: {
  index: string;
  title: string;
  owner: string;
  description: string;
  facts: string[];
  links?: Array<{ to: string; label: string }>;
  tone?: 'ok' | 'warn' | 'bad' | 'muted';
}) {
  return (
    <article className="arch-layer">
      <div className="arch-layer__top">
        <span className="arch-layer__index">{index}</span>
        <span className={`arch-layer__marker arch-layer__marker--${tone}`} />
      </div>
      <p className="arch-layer__owner">{owner}</p>
      <h3>{title}</h3>
      <p className="arch-layer__description">{description}</p>
      <ul>{facts.map((fact) => <li key={fact}>{fact}</li>)}</ul>
      {links?.length ? <div className="arch-layer__links">{links.map((link) =>
        <Link key={link.to} to={link.to}>{link.label} ↗</Link>)}</div> : null}
    </article>
  );
}

function ServiceRow({ service }: { service: ServiceRecord }) {
  return (
    <div className="arch-service-row">
      <span className={`arch-service-dot arch-service-dot--${toneFor(service.state)}`} />
      <span className="arch-service-name">{service.display_name || service.service_id}</span>
      <span className="arch-service-detail">{service.host}{service.port ? `:${service.port}` : ''}</span>
      <StatePill value={service.state} />
    </div>
  );
}

export default function ArchitecturePage() {
  const architecture = useResource(() => controlPlaneApi.architecture(), { intervalMs: 60000 });
  const services = useResource(() => controlPlaneApi.services(), { intervalMs: 15000 });
  const doctor = useResource(() => fetchRuntimeDoctor(), { intervalMs: 60000 });
  const verification = architecture.data?.last_verification;
  const serviceList = services.data?.services ?? [];
  const failures = doctor.data?.failures ?? [];

  return (
    <div className="architecture-page">
      <header className="arch-hero">
        <div>
          <p className="arch-eyebrow">NIBLIT AIOS · ARCHITECTURE / R28+</p>
          <h1>One authority. Connected intelligence.</h1>
          <p className="arch-lede">
            Core governs identity, memory, policy and execution. Cloud provides native inference.
            Lean supplies governed quantitative analysis. Desktop, mobile and MCP are interfaces
            to those capabilities—not competing authorities.
          </p>
        </div>
        <div className="arch-hero__meta">
          <span className="arch-contract">CONTROL PLANE</span>
          <span className="arch-contract">GOVERNED CAPABILITIES</span>
          <span className="arch-contract">EVIDENCE-LED HEALTH</span>
        </div>
      </header>

      <section className="arch-evidence" aria-label="Live architecture evidence">
        <article className="arch-evidence-card arch-evidence-card--primary">
          <div className="arch-evidence-card__label">Runtime doctor</div>
          <div className="arch-evidence-card__value">
            <StatePill value={doctor.data?.status} fallback={doctor.loading ? 'Checking…' : 'Not reported'} />
          </div>
          <p>{doctor.data ? `${doctor.data.dependencies.length} dependencies · ${failures.length} reported failures` : doctor.error || 'Waiting for the Core doctor contract'}</p>
          {doctor.data?.observed_at && <small>Observed {new Date(doctor.data.observed_at).toLocaleString()}</small>}
        </article>
        <article className="arch-evidence-card">
          <div className="arch-evidence-card__label">Architecture verification</div>
          <div className="arch-evidence-card__value">
            <StatePill value={verification ? (verification.verified ? 'Verified' : 'Not verified') : undefined}
              fallback={architecture.loading ? 'Checking…' : 'Not reported'} />
          </div>
          <p>{verification?.detail || (architecture.error ? architecture.error : 'Core architecture catalogue and wiring check')}</p>
          {verification?.verified_at && <small>Verified {new Date(verification.verified_at).toLocaleString()}</small>}
        </article>
        <article className="arch-evidence-card">
          <div className="arch-evidence-card__label">Managed service inventory</div>
          <div className="arch-evidence-card__value arch-number">{services.data?.healthy ?? '—'} <span>/ {serviceList.length}</span></div>
          <p>{services.data ? 'Healthy services reported by Core' : services.error || 'Waiting for the service inventory'}</p>
          <small>{services.data?.offline ?? '—'} offline · {services.data?.listening ?? '—'} listening</small>
        </article>
      </section>

      <section className="arch-section">
        <div className="arch-section__heading">
          <div><p className="arch-eyebrow">SYSTEM TOPOLOGY</p><h2>Architecture layers</h2></div>
          <span>Responsibility and authority boundaries</span>
        </div>
        <div className="arch-flow">
          <div className="arch-edge arch-edge--top">
            <span>Operator · Niblit UI · Android · Gemini / external MCP clients</span>
          </div>
          <div className="arch-flow__down" aria-hidden="true">↓ governed requests</div>
          <LayerCard index="01" title="Niblit Core" owner="SOLE AUTHORITY" tone="ok"
            description="The control plane and decision authority for the entire system."
            facts={['Identity, role, scope and workspace policy', 'Capability registry and governed tool execution', 'Operator approvals, task lifecycle and audit receipts', 'Runtime supervisor and dependency doctor']}
            links={[{ to: '/control', label: 'Control plane' }, { to: '/capabilities', label: 'Capabilities' }]} />
          <div className="arch-branches" aria-hidden="true"><span /><span /><span /></div>
          <div className="arch-grid">
            <LayerCard index="02" title="Cloud inference" owner="MODEL & INFERENCE RUNTIME" tone="ok"
              description="Core delegates inference to the Cloud model manager; model identity and readiness come from its real catalogue."
              facts={['Native GGUF / llama.cpp runtime', 'Niblit is a composite cognitive profile over a selected base model', 'No independent approval or execution authority']}
              links={[{ to: '/models', label: 'Model inventory' }, { to: '/chat', label: 'Chat' }]} />
            <LayerCard index="03" title="Canonical memory" owner="CORE-OWNED KNOWLEDGE" tone="ok"
              description="Core remains the source of truth. Search indexes and embeddings are derived representations, never a second facts authority."
              facts={['NiblitMemory and versioned memory records are canonical', 'Retrieval and RAG are read paths', 'Cloud vectors carry Core provenance and can be rebuilt']}
              links={[{ to: '/memory', label: 'Memory workspace' }]} />
            <LayerCard index="04" title="MemoryRuntime" owner="CLOUD DERIVATIVE INDEX" tone="warn"
              description="One Cloud facade owns backend selection and lifecycle; it does not own canonical knowledge."
              facts={['384-dimensional multilingual-e5-small embeddings', 'One selected backend: pgvector or in-process VectorStore', 'Pool health and closure belong to MemoryRuntime', 'Production pgvector readiness still requires a configured DSN and supervised proof']} />
            <LayerCard index="05" title="Lean analysis & execution" owner="GOVERNED DOMAIN SERVICE" tone="warn"
              description="Quantitative analysis and paper trading are connected through Core-registered capabilities and the supervised dependency graph."
              facts={['niblit-lean-algos is a first-class subsystem', 'Analysis produces evidence and proposals—not approvals', 'Demo / dry-run is separate from live trading', 'No live order is implied by a healthy service']}
              links={[{ to: '/market', label: 'Market desk' }, { to: '/trading', label: 'Trading status' }]} />
            <LayerCard index="06" title="Native AIOS foundation" owner="RUST CONTRACT WORKSPACE" tone="muted"
              description="The Rust workspace is an isolated host-side scaffold for future runtime and kernel contracts."
              facts={['aios_runtime and kernel crates', 'Compile-checkable contracts; not a bootable OS', 'No firmware, EFI, BCD or boot-chain modification']}
              links={[{ to: '/architecture', label: 'Architecture evidence' }]} />
          </div>
          <div className="arch-flow__down" aria-hidden="true">↑ results, telemetry and audit evidence</div>
          <div className="arch-edge arch-edge--bottom">
            <span>Core audit ledger · W3C trace context · runtime doctor · service identity</span>
          </div>
        </div>
      </section>

      <section className="arch-section">
        <div className="arch-section__heading">
          <div><p className="arch-eyebrow">INTERFACES & PERMISSIONS</p><h2>Governed access paths</h2></div>
          <span>Transport never becomes authority</span>
        </div>
        <div className="arch-grid arch-grid--three">
          <LayerCard index="A" title="Desktop Commander" owner="OBSERVE → APPROVED CHANGE"
            description="Desktop visibility is distinct from changing the machine."
            facts={['Read-only inspection is separate from mutation', 'Writes stay inside canonical workspaces', 'Process execution requires Core approval and audit admission', 'Screen input and WoL remain separate approval-gated capabilities']}
            links={[{ to: '/desktop', label: 'Desktop controls' }]} />
          <LayerCard index="B" title="MCP & external clients" owner="ADAPTERS ONLY"
            description="Gemini, ChatGPT and other clients call the same Core facade as the local UI."
            facts={['Identity, scopes, workspace and capability availability checked by Core', 'Read-only collaborator scope does not grant approval', 'No shell, arbitrary writes or execution authority from gateway transport']}
            links={[{ to: '/capabilities', label: 'MCP capabilities' }]} />
          <LayerCard index="C" title="UI & mobile" owner="PRESENTATION CLIENTS"
            description="Desktop and Android surfaces display Core-owned state and invoke governed contracts."
            facts={['No local parallel policy or approval store', 'Cloud inference through fixed native routes', 'Mobile trading actions remain Core-governed', 'Private tailnet ingress does not publish internal service ports']}
            links={[{ to: '/overview', label: 'System overview' }]} />
        </div>
      </section>

      <section className="arch-section arch-runtime">
        <div className="arch-section__heading">
          <div><p className="arch-eyebrow">OBSERVED STATE · READ ONLY</p><h2>Runtime services</h2></div>
          <Link to="/control">Open full control plane ↗</Link>
        </div>
        {services.error && <p className="arch-error" role="alert">Core service inventory unavailable: {services.error}</p>}
        {serviceList.length > 0 ? (
          <div className="arch-service-list">{serviceList.map((service) =>
            <ServiceRow key={service.service_id} service={service} />)}</div>
        ) : <p className="arch-empty">{services.loading ? 'Reading service inventory…' : 'No service records reported by Core.'}</p>}
        {failures.length > 0 && (
          <div className="arch-failures">
            <h3>Doctor findings</h3>
            <ul>{failures.map((failure, index) => <li key={`${index}-${failure}`}>{failure}</li>)}</ul>
          </div>
        )}
      </section>

      <footer className="arch-footnote">
        <strong>Interpretation rule:</strong> documented architecture, configured topology and live health are separate evidence classes.
        A layer shown here describes its intended ownership; only the live doctor and service inventory can confirm current runtime state.
      </footer>
    </div>
  );
}
