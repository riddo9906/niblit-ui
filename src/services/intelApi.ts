import { apiUrl } from '../config/api';

/**
 * Typed client for the R20 Internet Manager and Memory Intelligence surface.
 *
 * Every method calls the Core API; nothing is derived or cached locally. Field
 * names mirror the stored contracts (`niblit.internet-research/1`,
 * `niblit.memory-record/1`) so a contract change surfaces as a type error here.
 */

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    signal: init?.signal ?? AbortSignal.timeout(120000),
  });
  const text = await response.text();
  let payload: unknown = null;
  if (text) {
    try {
      payload = JSON.parse(text);
    } catch {
      payload = text;
    }
  }
  if (!response.ok) {
    const record = (payload ?? {}) as Record<string, unknown>;
    const detail = record.detail;
    const message = typeof detail === 'string' ? detail : detail ? JSON.stringify(detail) : `HTTP ${response.status}`;
    throw new Error(message);
  }
  return payload as T;
}

export interface ResearchSource {
  source_id: string;
  url: string;
  canonical_url: string;
  domain?: string;
  status: string;
  sha256?: string | null;
  bytes?: number | null;
  content_type?: string | null;
  detail?: string | null;
}

export interface ResearchEvidence {
  evidence_id: string;
  source_id: string;
  document_id: string;
  passage_id: string;
  relationship: string;
  quote: string;
  content_sha256: string;
  location: { section?: string | null; page?: number | null; ordinal?: number | null };
}

export interface ResearchClaim {
  claim_id: string;
  text: string;
  claim_type: 'quantitative' | 'comparative' | 'descriptive';
  verification_status: 'pending' | 'supported' | 'unverified' | 'refuted';
  assessment: { method: string; limitations: string[]; covers?: Record<string, unknown> };
  evidence: ResearchEvidence[];
}

export interface Citation {
  citation_id: string;
  claim_id: string;
  evidence_id: string;
  resolved: boolean;
  detail: { checks?: Array<{ check: string; ok: boolean }> };
}

export interface ResearchDocument {
  document_id: string;
  source_id: string;
  mime: string;
  parser: string;
  parser_version: string;
  title: string | null;
  language: string | null;
  passage_count?: number;
  warnings: string[];
  extracted_sha256: string;
}

export interface ResearchResult {
  contract: string;
  research_id: string;
  status: 'created' | 'running' | 'completed' | 'partial' | 'failed';
  request: { objective: string; created_at?: string; subjects?: string[]; constraints?: string[] };
  query_plan: { subjects: string[]; facets: string[]; queries: Array<{ text: string; facet: string; rationale: string }>; constraints: string[] };
  sources: ResearchSource[];
  documents: ResearchDocument[];
  claims: ResearchClaim[];
  citations: Citation[];
  synthesis: { summary: string; limitations: string[]; unresolved_questions: string[]; method: string; model: string | null };
  retrieval_evaluation: { status: string; method?: string; metrics?: Record<string, number>; reason?: string };
  provenance: { request_id: string; trace_id?: string | null; duration_ms?: number; synthesis_method?: string };
  incomplete_stages: Array<{ stage: string; reason: string }>;
}

export interface MemoryEvidenceLink {
  evidence_id?: string;
  source_id?: string;
  relationship: string;
  quote: string;
  content_sha256: string;
}

export interface MemoryRecord {
  contract: string;
  memory_id: string;
  version: number;
  memory_type: 'working' | 'episodic' | 'semantic' | 'procedural' | 'prospective' | 'evidence';
  subject: { entity_id: string; name: string; entity_type: string; aliases?: string[] };
  predicate: string;
  object: Record<string, unknown> & { value?: number; unit?: string; text?: string; kind?: string; condition?: { value: number; unit: string } };
  validity: { recorded_at: number; valid_from?: number | null; valid_until?: number | null };
  epistemic_status: { classification: string; confidence_method: string; limitations: string[] };
  provenance: { research_id: string | null; source_ids: string[]; evidence_ids: string[]; trace_id?: string | null };
  lifecycle: { status: string; supersedes?: number | null; superseded_by?: number | null };
  evidence: MemoryEvidenceLink[];
  history?: MemoryRecord[];
  relations?: Array<{ relation: string; from_ref: string; to_ref: string }>;
}

export interface MemoryQueryResult {
  contract: string;
  query: string;
  results: MemoryRecord[];
  excluded: Array<{ memory_id: string; version?: number; reason: string }>;
  count: number;
  semantic_search: { available: boolean; reason: string };
}

export interface InternetCapabilities {
  contract: string;
  providers: Array<{ provider: string; available: boolean; requires_credentials: boolean; reason?: string; documented_api?: string }>;
  cloud: { available: boolean; base_url: string; reason: string };
  semantic_index: { available: boolean; reason: string };
  storage: { path: string };
}

export interface MemoryCapabilities {
  contract: string;
  memory_types: string[];
  storage: { path: string; engine: string; fts: string };
  semantic_search: { available: boolean; reason: string };
  scheduler: { owned_by: string };
}

export const intelApi = {
  internetCapabilities: () => request<InternetCapabilities>('/internet/capabilities'),
  submitResearch: (objective: string) =>
    request<{ research_id: string; status: string; result: ResearchResult }>('/internet/research', {
      method: 'POST',
      body: JSON.stringify({ objective, wait: true, budget: { max_queries: 6, max_sources: 6, per_query_results: 2, deadline_ms: 240000 } }),
    }),
  research: (researchId: string) => request<ResearchResult>(`/internet/research/${researchId}`),
  researchIndex: () => request<{ records: Array<{ research_id: string; objective: string; status: string; created_at: number }> }>('/internet/research?limit=20'),
  memoryCapabilities: () => request<MemoryCapabilities>('/memory/capabilities'),
  memorySearch: (query: string) =>
    request<MemoryQueryResult>(`/memory/search?q=${encodeURIComponent(query)}&include_history=true&limit=20`),
  ingestResearch: (researchId: string) =>
    request<{ research_id: string; claims_considered: number; created: number; duplicates: number; superseded: number; contradictions: number; rejected: number }>(
      `/memory/ingest/research/${researchId}`, { method: 'POST' },
    ),
  memoryLifecycle: (memoryId: string, action: 'archive' | 'expire' | 'restore', reason: string) =>
    request<{ action: string; memory: MemoryRecord }>(`/memory/records/${memoryId}/lifecycle`, {
      method: 'POST', body: JSON.stringify({ action, reason }),
    }),
};
