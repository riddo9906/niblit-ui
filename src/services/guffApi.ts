import { apiUrl } from '../config/api';

export interface GuffFinding {
  severity: 'error' | 'warning' | 'info' | string;
  source: string;
  file_path: string;
  rule: string;
  message: string;
  line: number;
}

export interface GuffChallenge {
  challenger: string;
  target_role: string;
  severity: 'blocker' | 'warning' | 'info' | string;
  claim: string;
  evidence: string;
  resolved: boolean;
  resolution: string;
}

export interface GuffReviewReport {
  target: string;
  approved: boolean;
  risk_level: string;
  score: number;
  findings: GuffFinding[];
  challenges: GuffChallenge[];
  verification: Record<string, unknown>;
  summary: string;
}

export interface GuffSpecialistContribution {
  role: string;
  model_id: string;
  summary: string;
  confidence: number;
  latency_ms: number;
  passed: boolean;
}

export interface GuffCouncilSession {
  session_id: string;
  goal: string;
  repo_roots: string[];
  contributions: GuffSpecialistContribution[];
  challenges: GuffChallenge[];
  visual_evidence?: Array<Record<string, unknown>>;
  review_report: GuffReviewReport | null;
  verdict: string;
  consensus: boolean;
  dissent: string[];
  status: string;
}

export interface GuffSpecialistMetric {
  calls: number;
  passes: number;
  failures: number;
  pass_rate: number;
  defects_caught: number;
  overrides: number;
  override_rate: number;
  avg_latency_ms: number;
}

export interface GuffMetricsResponse {
  roles: Record<string, string>;
  specialists: Record<string, GuffSpecialistMetric>;
  identity_source?: string;
  registry?: {
    contract: string;
    identity_source: string;
    verified: boolean;
  };
}

export interface GuffTaskResult {
  task: { id: string; state: string; intent: string };
  session: GuffCouncilSession | null;
  awaiting_authorization?: boolean;
}

async function postJson<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const response = await fetch(apiUrl(path), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${path}`);
  }
  return response.json() as Promise<T>;
}

export const guffApi = {
  metrics: async (signal?: AbortSignal): Promise<GuffMetricsResponse> => {
    const response = await fetch(apiUrl('/api/guff/metrics'), { signal });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status} from /api/guff/metrics`);
    }
    return response.json() as Promise<GuffMetricsResponse>;
  },
  review: (params: {
    target?: string;
    diff_text?: string;
    files?: string[];
    verification_result?: Record<string, unknown>;
  }) => postJson<GuffReviewReport>('/api/guff/review', params),
  runCouncil: (params: {
    goal: string;
    target?: string;
    repo_roots?: string[];
    diff_text?: string;
    use_live_llm?: boolean;
    include_live_frame?: boolean;
    live_monitor?: number;
    visual_inputs?: unknown[];
    verification_result?: Record<string, unknown>;
    use_memory_context?: boolean;
    as_task?: boolean;
    auto_authorize?: boolean;
  }) =>
    postJson<GuffCouncilSession | GuffTaskResult>('/api/guff/council', params),
};
