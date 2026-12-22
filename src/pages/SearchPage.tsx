import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  searchApi,
  type DiscoverOptions,
  type InternetCapabilities,
  type SearchDiscovery,
  type SearchResult,
} from '../services/searchApi';
import { cn } from '../lib/utils';
import { buildSourceNote } from '../lib/searchSourceNote';

/**
 * Internet Search workspace.
 *
 * It is deliberately not the Browser: each row here is a stored, extracted
 * passage from a fetched document, with its source, retrieval timestamp and
 * evidence status. The workspace can open a result in the Browser, send the
 * query to Research, ask Chat about it, or propose the research for authorised
 * memory admission.
 */

const HISTORY_KEY = 'niblit.search.history.v1';

function readHistory(): string[] {
  try {
    const value = JSON.parse(localStorage.getItem(HISTORY_KEY) || '[]');
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').slice(0, 8) : [];
  } catch {
    return [];
  }
}

function remember(query: string) {
  const next = [query, ...readHistory().filter((item) => item !== query)].slice(0, 8);
  try { localStorage.setItem(HISTORY_KEY, JSON.stringify(next)); } catch { /* optional history */ }
}

function hostOf(url?: string | null): string {
  if (!url) return '';
  try { return new URL(url).host; } catch { return ''; }
}

function statusTone(status?: string): string {
  if (!status) return 'unknown';
  if (['completed', 'ok', 'extracted', 'verified', 'supported'].includes(status)) return 'ok';
  if (['partial', 'unverified', 'pending', 'degraded'].includes(status)) return 'warn';
  return 'bad';
}

function citationState(result: SearchResult): { label: string; tone: string } {
  const statuses = (result.claims ?? []).map((claim) => claim.verification_status || 'unverified');
  if (statuses.some((status) => status === 'verified' || status === 'supported')) {
    return { label: 'Verified citation', tone: 'ok' };
  }
  if (statuses.length > 0) return { label: 'Unverified evidence', tone: 'warn' };
  return { label: 'Extracted passage', tone: 'neutral' };
}

export default function SearchPage() {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const [query, setQuery] = useState(params.get('q') || '');

  const [mode, setMode] = useState<DiscoverOptions['mode']>('lexical');
  const [limit, setLimit] = useState(10);
  const [maxSources, setMaxSources] = useState(6);
  const [domainFilter, setDomainFilter] = useState('');
  const [result, setResult] = useState<SearchDiscovery | null>(null);
  const [capabilities, setCapabilities] = useState<InternetCapabilities | null>(null);
  const [capabilityError, setCapabilityError] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [history, setHistory] = useState<string[]>(readHistory);

  useEffect(() => {
    const controller = new AbortController();
    searchApi.capabilities(controller.signal)
      .then(setCapabilities)
      .catch((cause: Error) => { if (!controller.signal.aborted) setCapabilityError(cause.message); });
    return () => controller.abort();
  }, []);

  const providerSummary = useMemo(() => {
    const providers = capabilities?.providers ?? [];
    const available = providers.filter((provider) => provider.available);
    return { providers, available };
  }, [capabilities]);

  const run = useCallback(async (text: string) => {
    const trimmed = text.trim();
    if (trimmed.length < 2) { setError('Enter at least two characters.'); return; }
    setBusy(true);
    setError('');
    setNotice('');
    remember(trimmed);
    setHistory(readHistory());
    try {
      const payload = await searchApi.discover(trimmed, {
        mode, limit, maxSources, maxQueries: 3,
      });
      setResult(payload);
    } catch (cause) {
      setResult(null);
      setError(cause instanceof Error ? cause.message : 'Search failed');
    } finally {
      setBusy(false);
    }
  }, [mode, limit, maxSources]);

  async function admitToMemory() {
    if (!result) return;
    setNotice('');
    try {
      const summary = await searchApi.admitResearch(result.research_id);
      setNotice(
        `Memory admission for ${result.research_id}: ${summary.created} created · ${summary.duplicates} duplicates · ` +
        `${summary.superseded} superseded · ${summary.contradictions} contradictions · ${summary.rejected} rejected ` +
        `(of ${summary.claims_considered} claims).`,
      );
    } catch (cause) {
      setNotice(`Memory admission refused: ${cause instanceof Error ? cause.message : 'unknown error'}`);
    }
  }

  const results = useMemo(() => {
    const rows = result?.results ?? [];
    const term = domainFilter.trim().toLowerCase();
    if (!term) return rows;
    return rows.filter((row) =>
      [row.domain, row.title, row.url, row.excerpt].join(' ').toLowerCase().includes(term));
  }, [result, domainFilter]);

  const incomplete = result?.incomplete_stages ?? [];
  const sourceNote = useMemo(
    () => buildSourceNote(capabilities, capabilityError),
    [capabilities, capabilityError],
  );
  const resultIsPartial = Boolean(
    result &&
      (result.status !== 'completed' ||
        result.degraded ||
        result.retrieval?.degraded ||
        incomplete.length > 0),
  );
  const showSourceNote = Boolean(result) && (result!.results.length === 0 || resultIsPartial);

  return (
    <div className="search-workspace">
      <header className="search-hero">
        <div>
          <p className="launcher__eyebrow">INTERNET SEARCH</p>
          <h1>Discover and cite the Internet</h1>
          <p>
            Core's Internet Manager plans the queries, discovers sources through the configured providers,
            acquires them over the connection-bound transport, extracts passages and assesses evidence.
            This workspace displays those stored results — it is not a browser.
          </p>
        </div>
        <div className="search-providers">
          <h2>Providers</h2>
          {capabilityError && <p className="search-error">Capability probe failed: {capabilityError}</p>}
          {!capabilities && !capabilityError && <p className="muted">Probing provider registry…</p>}
          {providerSummary.providers.map((provider) => (
            <div key={provider.provider} className="search-provider">
              <span className={cn('search-dot', provider.available ? 'search-dot--ok' : 'search-dot--bad')} />
              <code>{provider.provider}</code>
              <span className="search-provider__reason">
                {provider.available ? 'available' : provider.reason || 'unavailable'}
              </span>
            </div>
          ))}
          {capabilities && (
            <p className="search-provider__foot">
              Semantic index: {capabilities.semantic_index?.available ? 'available' : 'unavailable'} ·
              {' '}Cloud: {capabilities.cloud?.available ? 'available' : capabilities.cloud?.reason || 'unavailable'}
            </p>
          )}
        </div>
      </header>

      <form className="search-bar" onSubmit={(event) => { event.preventDefault(); void run(query); }}>
        <input
          aria-label="Search the Internet"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="Search for current technical documentation, standards or evidence…"
          autoFocus
        />
        <button type="submit" className="search-bar__submit" disabled={busy}>
          {busy ? 'Retrieving…' : 'Search'}
        </button>
        <div className="search-bar__options">
          <label>
            Retrieval
            <select value={mode} onChange={(event) => setMode(event.target.value as DiscoverOptions['mode'])}>
              <option value="lexical">Lexical (BM25)</option>
              <option value="semantic">Semantic (requires Cloud embedding)</option>
              <option value="hybrid">Hybrid (RRF fusion)</option>
            </select>
          </label>
          <label>
            Results
            <select value={limit} onChange={(event) => setLimit(Number(event.target.value))}>
              {[5, 10, 15, 25].map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label>
            Sources
            <select value={maxSources} onChange={(event) => setMaxSources(Number(event.target.value))}>
              {[3, 4, 6, 8, 10].map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
        </div>
      </form>

      {history.length > 0 && (
        <div className="search-history">
          <span>Recent</span>
          {history.map((item) => (
            <button key={item} type="button" onClick={() => { setQuery(item); void run(item); }}>{item}</button>
          ))}
        </div>
      )}

      {error && <div className="search-error" role="alert">{error}</div>}

      {busy && (
        <div className="search-progress" role="status">
          Planning queries, contacting providers, acquiring documents and indexing passages. A request with
          several sources can take up to a minute.
        </div>
      )}

      {result && (
        <section className="search-results">
          <div className="search-results__head">
            <div>
              <h2>{result.query}</h2>
              <p>
                {result.count} passage{result.count === 1 ? '' : 's'} from {result.sources.length} fetched source
                {result.sources.length === 1 ? '' : 's'} · research <code>{result.research_id}</code> ·
                {' '}status <span className={`search-badge search-badge--${statusTone(result.status)}`}>{result.status}</span>
              </p>
              <p className="muted">
                Retrieval {result.retrieval?.executed_mode ?? 'lexical'}
                {result.retrieval?.requested_mode && result.retrieval.requested_mode !== result.retrieval.executed_mode
                  ? ` (requested ${result.retrieval.requested_mode} — ${result.retrieval.degraded ? 'degraded to the available strategy' : 'no substitution'})`
                  : ''}
                {result.provenance?.trace_id ? ` · trace ${String(result.provenance.trace_id)}` : ''}
              </p>
              {result.retrieval?.note && (
                <p className="search-notice" role="status">{result.retrieval.note}</p>
              )}
            </div>
            <div className="search-results__actions">
              <button type="button" onClick={() => void admitToMemory()}>Propose memory admission</button>
              <Link to={`/intel?objective=${encodeURIComponent(result.query)}`}>Open in Research</Link>
              <Link to={`/chat?prompt=${encodeURIComponent(`Summarise the evidence found for: ${result.query}`)}`}>Ask Chat</Link>
            </div>
          </div>

          {notice && <div className="search-notice" role="status">{notice}</div>}

          {incomplete.length > 0 && (
            <div className="search-incomplete" role="status">
              <strong>Incomplete stages</strong> — these are reported, not hidden:
              <ul>
                {incomplete.map((stage, index) => (
                  <li key={`${stage.stage}-${index}`}><code>{stage.stage}</code> {stage.reason}</li>
                ))}
              </ul>
            </div>
          )}

          {showSourceNote && (
            <div className="search-notice" role="status" data-testid="search-source-note">
              {sourceNote}
            </div>
          )}

          {result.results.length > 0 && (
            <div className="search-filter">
              <input aria-label="Filter results" placeholder="Filter by domain, title or text…"
                     value={domainFilter} onChange={(event) => setDomainFilter(event.target.value)} />
              <span>{results.length} shown</span>
            </div>
          )}

          {result.results.length === 0 && (
            <div className="search-empty">
              <h3>No passages were retrieved</h3>
              <p>
                {incomplete.length > 0
                  ? 'The pipeline reported the stages above; no result is substituted for a failed stage.'
                  : 'The providers returned no source that could be acquired and extracted. Try a more specific query.'}
              </p>
            </div>
          )}

          <ol className="search-result-list">
            {results.map((row) => {
              const citation = citationState(row);
              return (
                <li key={row.passage_id} className="search-result">
                  <div className="search-result__head">
                    <a href={row.url || '#'} target="_blank" rel="noreferrer" className="search-result__title">
                      {row.title || hostOf(row.url) || 'Untitled source'}
                    </a>
                    <span className={cn('search-badge', `search-badge--${citation.tone}`)}>{citation.label}</span>
                    <span className="search-badge search-badge--neutral">Fetched source</span>
                  </div>
                  <p className="search-result__meta">
                    <code>{row.domain || hostOf(row.url)}</code>
                    {typeof row.score === 'number' && <> · score {row.score.toFixed(3)}</>}
                    {row.page != null && <> · page {row.page}</>}
                    {row.section && <> · section {row.section}</>}
                    {row.retrieved_at && <> · retrieved {new Date(row.retrieved_at).toLocaleString()}</>}
                    {row.http_status != null && <> · HTTP {row.http_status}</>}
                  </p>
                  <p className="search-result__excerpt">{row.excerpt}</p>
                  <div className="search-result__actions">
                    <button type="button" onClick={() => navigate(`/browser?url=${encodeURIComponent(row.url || '')}`)}
                            disabled={!row.url}>Open in Browser</button>
                    <Link to={`/intel?objective=${encodeURIComponent(result.query)}`}>Send to Research</Link>
                    <Link to={`/chat?prompt=${encodeURIComponent(
                      `Explain this extracted passage and compare it with Niblit memory. Source: ${row.url}\n\n${row.excerpt}`,
                    )}`}>Discuss in Chat</Link>
                    <span className="search-result__id" title={row.sha256 || undefined}>
                      {row.passage_id}
                    </span>
                  </div>
                </li>
              );
            })}
          </ol>

          <details className="search-sources">
            <summary>Fetched sources · {result.sources.length}</summary>
            <table>
              <thead><tr><th>Domain</th><th>Status</th><th>Type</th><th>Retrieved</th></tr></thead>
              <tbody>
                {result.sources.map((source) => (
                  <tr key={source.source_id}>
                    <td><a href={source.url} target="_blank" rel="noreferrer">{source.domain || hostOf(source.url)}</a></td>
                    <td><span className={`search-badge search-badge--${statusTone(source.status)}`}>{source.status}</span></td>
                    <td>{source.content_type || '—'}</td>
                    <td>{source.retrieved_at ? new Date(source.retrieved_at).toLocaleTimeString() : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </section>
      )}

      {!result && !busy && !error && (
        <div className="search-empty search-empty--start">
          <h3>Try a real query</h3>
          <p>Results are fetched live. Nothing on this page is sample data.</p>
          <div className="search-suggestions">
            {['latest official documentation for Tauri v2 WebView capabilities',
              'SQLite FTS5 BM25 ranking documentation',
              'Microsoft UI Automation overview'].map((example) => (
              <button key={example} type="button" onClick={() => { setQuery(example); void run(example); }}>
                {example}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
