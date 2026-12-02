import { apiUrl } from '../config/api';

/**
 * Internet Search client. Every value here is returned by Core's Internet
 * Manager: results are extracted passages, sources are fetched documents, and
 * citations are evidence-bound. The browser computes no result and invents no
 * provider.
 */
export interface SearchClaim {
  claim_id?: string;
  verification_status?: string;
}

export interface SearchResult {
  passage_id: string;
  excerpt: string;
  section?: string | null;
  page?: number | null;
  score?: number | null;
  retrieval_source?: string;
  title?: string | null;
  url?: string | null;
  canonical_url?: string | null;
  domain?: string | null;
  source_id?: string | null;
  document_id?: string | null;
  content_type?: string | null;
  retrieved_at?: string | null;
  http_status?: number | null;
  sha256?: string | null;
  claims?: SearchClaim[];
}

export interface SearchSource {
  source_id: string;
  url: string;
  canonical_url?: string;
  domain?: string;
  title?: string | null;
  status?: string;
  content_type?: string | null;
  http_status?: number | null;
  retrieved_at?: string | null;
  detail?: string | null;
}

export interface SearchDiscovery {
  contract: string;
  query: string;
  research_id: string;
  status: string;
  results: SearchResult[];
  count: number;
  sources: SearchSource[];
  citations: Array<Record<string, unknown>>;
  retrieval: {
    requested_mode?: string;
    executed_mode?: string;
    degraded?: boolean;
    note?: string;
    embedding?: Record<string, unknown>;
  };
  degraded?: boolean;
  retrieval_algorithm?: Record<string, unknown>;
  retrieval_evaluation?: Record<string, unknown>;
  incomplete_stages: Array<{ stage: string; reason: string }>;
  provenance?: Record<string, unknown>;
}

export interface ProviderStatus {
  provider: string;
  available: boolean;
  requires_credentials?: boolean;
  reason?: string;
  notes?: string;
}

export interface InternetCapabilities {
  contract: string;
  providers: ProviderStatus[];
  cloud: { available?: boolean; reason?: string; model?: string | null };
  lean: { base_url?: string; configured?: boolean };
  semantic_index?: Record<string, unknown>;
}

export interface DiscoverOptions {
  mode: 'lexical' | 'semantic' | 'hybrid';
  limit: number;
  maxSources: number;
  maxQueries: number;
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(180_000),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok) {
    const detail = payload && typeof payload === 'object'
      ? payload.detail || payload.error || payload.title
      : null;
    throw new Error(typeof detail === 'string' ? detail : `Core returned ${response.status}`);
  }
  return payload as T;
}

export const searchApi = {
  capabilities: (signal?: AbortSignal) =>
    json<InternetCapabilities>('/internet/capabilities', { signal }),
  discover: (query: string, options: DiscoverOptions, signal?: AbortSignal) =>
    json<SearchDiscovery>('/internet/search/discover', {
      method: 'POST',
      body: JSON.stringify({
        query,
        mode: options.mode,
        limit: options.limit,
        max_sources: options.maxSources,
        max_queries: options.maxQueries,
      }),
      signal,
    }),
  admitResearch: (researchId: string) =>
    json<{ created: number; duplicates: number; superseded: number; contradictions: number; rejected: number; claims_considered: number }>(
      `/memory/ingest/research/${encodeURIComponent(researchId)}`,
      { method: 'POST' },
    ),
};
