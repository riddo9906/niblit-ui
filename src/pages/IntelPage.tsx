import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  intelApi,
  type InternetCapabilities,
  type MemoryCapabilities,
  type MemoryQueryResult,
  type ResearchResult,
} from '../services/intelApi';

/**
 * Internet Manager and Memory Intelligence workspace.
 *
 * Both tabs display what Core returned, including partial results, unresolved
 * citations and provider unavailability. No value on this page is computed in
 * the browser.
 */

type Tab = 'research' | 'memory';

const badge = (status: string) => {
  const tone = status === 'supported' || status === 'completed' || status === 'active'
    ? '#3f9b6b'
    : status === 'partial' || status === 'unverified' || status === 'pending'
      ? '#b98a2f'
      : '#a4483f';
  return { tone, label: status.replace(/_/g, ' ') };
};

export default function IntelPage() {
  const [tab, setTab] = useState<Tab>('research');
  const [objective, setObjective] = useState(
    'Research the physical, thermal and corrosion properties of galvanised mild steel and 304 stainless steel. Compare the materials for outdoor fabrication and explain the limitations of the comparison.',
  );
  const [research, setResearch] = useState<ResearchResult | null>(null);
  const [ingest, setIngest] = useState<string | null>(null);
  const [memoryQuery, setMemoryQuery] = useState('304 stainless steel corrosion');
  const [memory, setMemory] = useState<MemoryQueryResult | null>(null);
  const [capabilities, setCapabilities] = useState<InternetCapabilities | null>(null);
  const [memoryCapabilities, setMemoryCapabilities] = useState<MemoryCapabilities | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [searchParams] = useSearchParams();

  // A Search result can hand its query to Research without re-typing it.
  useEffect(() => {
    const incoming = searchParams.get('objective');
    if (incoming) setObjective(incoming);
    if (searchParams.get('tab') === 'memory') setTab('memory');
  }, [searchParams]);

  useEffect(() => {
    intelApi.internetCapabilities().then(setCapabilities).catch((exc: Error) => setError(exc.message));
    intelApi.memoryCapabilities().then(setMemoryCapabilities).catch(() => undefined);
  }, []);

  const run = useCallback(async (label: string, work: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    try {
      await work();
    } catch (exc) {
      setError(`${label} failed — ${exc instanceof Error ? exc.message : String(exc)}`);
    } finally {
      setBusy(null);
    }
  }, []);

  const submit = () => run('Research', async () => {
    const response = await intelApi.submitResearch(objective.trim());
    setResearch(response.result);
    setIngest(null);
    setTab('research');
  });

  const ingestResearch = () => {
    if (!research) return;
    return run('Memory ingestion', async () => {
      const summary = await intelApi.ingestResearch(research.research_id);
      setIngest(
        `created ${summary.created} · duplicates ${summary.duplicates} · superseded ${summary.superseded} · contradictions ${summary.contradictions} · rejected ${summary.rejected} (of ${summary.claims_considered} claims)`,
      );
      const result = await intelApi.memorySearch(memoryQuery);
      setMemory(result);
    });
  };

  const searchMemory = () => run('Memory search', async () => {
    setMemory(await intelApi.memorySearch(memoryQuery.trim()));
  });

  const lifecycle = (memoryId: string, action: 'archive' | 'restore') =>
    run(`Memory ${action}`, async () => {
      await intelApi.memoryLifecycle(memoryId, action, 'desktop operator action');
      setMemory(await intelApi.memorySearch(memoryQuery.trim()));
    });

  const tabStyle = (active: boolean): React.CSSProperties => ({
    padding: '6px 14px',
    borderRadius: 6,
    border: '1px solid var(--line, #2a2f36)',
    background: active ? 'var(--accent-soft, #1d2a24)' : 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    font: 'inherit',
  });

  return (
    <div className="ops-page">
      <header className="ops-header">
        <div>
          <h1 className="ops-title">Internet &amp; memory</h1>
          <p className="ops-sub">
            Research acquisition, citation validation and versioned knowledge, served by Core.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 12 }}>
          {capabilities?.providers.map((provider) => {
            const state = badge(provider.available ? 'active' : 'unavailable');
            return (
              <span key={provider.provider} title={provider.reason || provider.documented_api || ''}>
                <span style={{ color: state.tone }}>●</span> {provider.provider}
              </span>
            );
          })}
        </div>
      </header>

      {error && (
        <div className="panel" style={{ borderColor: '#a4483f', marginBottom: 12 }}>
          <strong>Error.</strong> {error}
        </div>
      )}

      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        <button style={tabStyle(tab === 'research')} onClick={() => setTab('research')}>Research</button>
        <button style={tabStyle(tab === 'memory')} onClick={() => setTab('memory')}>Memory</button>
      </div>

      {tab === 'research' && (
        <section style={{ display: 'grid', gap: 14 }}>
          <div className="panel">
            <label htmlFor="objective" style={{ fontSize: 12, opacity: 0.75 }}>Research objective</label>
            <textarea
              id="objective"
              value={objective}
              onChange={(event) => setObjective(event.target.value)}
              rows={3}
              style={{ width: '100%', marginTop: 6, font: 'inherit', background: 'transparent', color: 'inherit', border: '1px solid var(--line, #2a2f36)', borderRadius: 6, padding: 8 }}
            />
            <div style={{ display: 'flex', gap: 8, marginTop: 10, alignItems: 'center' }}>
              <button style={tabStyle(true)} onClick={submit} disabled={busy !== null}>
                {busy === 'Research' ? 'Researching…' : 'Run research'}
              </button>
              <button style={tabStyle(false)} onClick={() => void ingestResearch()} disabled={!research || busy !== null}>
                {busy === 'Memory ingestion' ? 'Ingesting…' : 'Ingest into memory'}
              </button>
              <span style={{ fontSize: 12, opacity: 0.7 }}>
                {capabilities?.cloud.available ? 'Cloud reachable' : `Cloud: ${capabilities?.cloud.reason ?? 'unavailable'}`}
                {' · '}
                {capabilities?.semantic_index.available ? 'semantic index available' : 'semantic retrieval unavailable'}
              </span>
            </div>
            {ingest && <p style={{ fontSize: 12, marginTop: 8 }}>{ingest}</p>}
          </div>

          {research && (
            <>
              <div className="panel">
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                  <div>
                    <strong>{research.research_id}</strong>
                    <p style={{ fontSize: 12, opacity: 0.75, margin: '4px 0 0' }}>
                      {research.request.subjects?.join(' · ')} — constraint: {research.request.constraints?.join(', ') || 'none'}
                    </p>
                  </div>
                  <span style={{ color: badge(research.status).tone }}>{badge(research.status).label}</span>
                </div>
                <div style={{ display: 'flex', gap: 18, fontSize: 12, marginTop: 10 }}>
                  <span>{research.sources.length} sources</span>
                  <span>{research.documents.reduce((sum, doc) => sum + (doc.passage_count ?? 0), 0)} passages</span>
                  <span>{research.claims.length} claims</span>
                  <span>{research.citations.filter((item) => item.resolved).length}/{research.citations.length} citations resolved</span>
                  <span>{research.provenance.duration_ms ?? '—'} ms</span>
                </div>
                {research.incomplete_stages.length > 0 && (
                  <ul style={{ fontSize: 12, color: '#b98a2f', marginTop: 8 }}>
                    {research.incomplete_stages.map((stage) => (
                      <li key={`${stage.stage}-${stage.reason}`}>{stage.stage}: {stage.reason}</li>
                    ))}
                  </ul>
                )}
              </div>

              <div className="panel">
                <h3 style={{ marginTop: 0, fontSize: 14 }}>Sources</h3>
                <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'grid', gap: 8 }}>
                  {research.sources.map((source) => (
                    <li key={source.source_id} style={{ fontSize: 12 }}>
                      <span style={{ color: badge(source.status === 'extracted' ? 'active' : 'unverified').tone }}>●</span>{' '}
                      <a href={source.canonical_url} target="_blank" rel="noreferrer" style={{ color: 'inherit' }}>{source.canonical_url}</a>
                      <div style={{ opacity: 0.65 }}>
                        {source.status} · {source.content_type ?? '—'} · {source.bytes ?? '—'} bytes · sha256 {(source.sha256 ?? '—').slice(0, 16)}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>

              <div className="panel">
                <h3 style={{ marginTop: 0, fontSize: 14 }}>Claims and evidence</h3>
                {research.claims.length === 0 && (
                  <p style={{ fontSize: 12, opacity: 0.75 }}>No citation-validated claims were produced in this run.</p>
                )}
                <ol style={{ paddingLeft: 18, display: 'grid', gap: 10 }}>
                  {research.claims.map((claim) => (
                    <li key={claim.claim_id} style={{ fontSize: 12 }}>
                      <span style={{ color: badge(claim.verification_status).tone }}>[{claim.verification_status}]</span>{' '}
                      {claim.text}
                      {claim.evidence.map((evidence) => (
                        <blockquote key={evidence.evidence_id} style={{ margin: '6px 0 0', paddingLeft: 10, borderLeft: '2px solid var(--line, #2a2f36)', opacity: 0.8 }}>
                          “{evidence.quote}”
                          <div style={{ opacity: 0.65 }}>
                            evidence {evidence.evidence_id} · passage {evidence.passage_id} · sha256 {evidence.content_sha256.slice(0, 12)}
                          </div>
                        </blockquote>
                      ))}
                    </li>
                  ))}
                </ol>
              </div>

              <div className="panel">
                <h3 style={{ marginTop: 0, fontSize: 14 }}>Synthesis ({research.synthesis.method})</h3>
                <p style={{ fontSize: 13 }}>{research.synthesis.summary || 'No synthesis produced.'}</p>
                <ul style={{ fontSize: 12, opacity: 0.8 }}>
                  {research.synthesis.limitations.map((item) => <li key={item}>{item}</li>)}
                </ul>
                {research.synthesis.unresolved_questions.length > 0 && (
                  <p style={{ fontSize: 12, opacity: 0.8 }}>
                    Unresolved: {research.synthesis.unresolved_questions.join('; ')}
                  </p>
                )}
              </div>
            </>
          )}
        </section>
      )}

      {tab === 'memory' && (
        <section style={{ display: 'grid', gap: 14 }}>
          <div className="panel">
            <div style={{ display: 'flex', gap: 8 }}>
              <input
                value={memoryQuery}
                onChange={(event) => setMemoryQuery(event.target.value)}
                onKeyDown={(event) => { if (event.key === 'Enter') void searchMemory(); }}
                aria-label="Memory query"
                style={{ flex: 1, font: 'inherit', background: 'transparent', color: 'inherit', border: '1px solid var(--line, #2a2f36)', borderRadius: 6, padding: 8 }}
              />
              <button style={tabStyle(true)} onClick={searchMemory} disabled={busy !== null}>
                {busy === 'Memory search' ? 'Searching…' : 'Search memory'}
              </button>
            </div>
            <p style={{ fontSize: 12, opacity: 0.7, marginBottom: 0 }}>
              {memoryCapabilities
                ? `${memoryCapabilities.memory_types.length} memory types · ${memoryCapabilities.storage.engine} + ${memoryCapabilities.storage.fts} · semantic: ${memoryCapabilities.semantic_search.available ? 'available' : memoryCapabilities.semantic_search.reason}`
                : 'Loading memory capabilities…'}
            </p>
          </div>

          {memory && (
            <>
              <div className="panel" style={{ fontSize: 12 }}>
                {memory.count} current record(s), {memory.excluded.length} excluded by lifecycle/filter.
                {memory.excluded.slice(0, 3).map((item) => (
                  <div key={`${item.memory_id}-${item.reason}`} style={{ opacity: 0.7 }}>
                    excluded {item.memory_id} v{item.version ?? '?'} — {item.reason}
                  </div>
                ))}
              </div>
              {memory.results.map((record) => {
                const state = badge(record.lifecycle.status);
                return (
                  <div className="panel" key={record.memory_id}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12 }}>
                      <div>
                        <strong>{record.subject.name}</strong>{' '}
                        <span style={{ opacity: 0.7 }}>{record.subject.entity_type}</span>
                        <p style={{ fontSize: 12, margin: '4px 0 0' }}>
                          {record.predicate} → {JSON.stringify(record.object)}
                        </p>
                      </div>
                      <div style={{ textAlign: 'right', fontSize: 12 }}>
                        <div style={{ color: state.tone }}>{state.label} · v{record.version}</div>
                        <div style={{ opacity: 0.7 }}>{record.epistemic_status.classification}</div>
                      </div>
                    </div>
                    <div style={{ fontSize: 12, opacity: 0.8, marginTop: 8 }}>
                      research {record.provenance.research_id ?? '—'} · evidence {record.evidence.length}
                      {record.history && record.history.length > 1 && ` · ${record.history.length} versions retained`}
                    </div>
                    {record.evidence.slice(0, 1).map((link) => (
                      <blockquote key={`${record.memory_id}-${link.evidence_id}`} style={{ margin: '8px 0 0', paddingLeft: 10, borderLeft: '2px solid var(--line, #2a2f36)', fontSize: 12, opacity: 0.85 }}>
                        “{link.quote}”
                        <div style={{ opacity: 0.65 }}>sha256 {link.content_sha256.slice(0, 12)}</div>
                      </blockquote>
                    ))}
                    <div style={{ display: 'flex', gap: 8, marginTop: 10 }}>
                      {record.lifecycle.status === 'active' ? (
                        <button style={tabStyle(false)} onClick={() => void lifecycle(record.memory_id, 'archive')} disabled={busy !== null}>Archive</button>
                      ) : (
                        <button style={tabStyle(false)} onClick={() => void lifecycle(record.memory_id, 'restore')} disabled={busy !== null}>Restore</button>
                      )}
                    </div>
                  </div>
                );
              })}
              {memory.results.length === 0 && (
                <div className="panel" style={{ fontSize: 12, opacity: 0.75 }}>
                  No memory records matched. Ingest a completed research result first.
                </div>
              )}
            </>
          )}
        </section>
      )}
    </div>
  );
}
