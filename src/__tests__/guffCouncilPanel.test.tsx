import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import GuffCouncilPanel from '../components/GuffCouncilPanel';
import { guffApi } from '../services/guffApi';

describe('GuffCouncilPanel & guffApi', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('renders GUFF Council, Code Review, and live NDC controls cleanly', () => {
    const html = renderToStaticMarkup(<GuffCouncilPanel />);
    expect(html).toContain('GUFF COLLABORATIVE INTELLIGENCE');
    expect(html).toContain('Run Code Review');
    expect(html).toContain('Run GUFF Council');
    // The durable task ledger is part of the panel's honest state surface.
    expect(html).toContain('DURABLE TASKS');
    expect(html).toContain('Run as durable task');
    expect(html).toContain('Include live NDC desktop frame (Vision)');
    expect(html).toContain('Live Feed &amp; Control');
  });

  it('calls /api/guff/metrics, /api/guff/review, and /api/guff/council', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/api/guff/metrics')) {
        return new Response(
          JSON.stringify({ roles: { developer: 'qwen', reasoner: 'llama3' }, specialists: {} }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/guff/review')) {
        return new Response(
          JSON.stringify({
            target: '.', approved: true, risk_level: 'low', score: 95,
            findings: [], challenges: [], verification: {}, summary: 'APPROVED',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/api/guff/council')) {
        return new Response(
          JSON.stringify({
            session_id: 's-1', goal: 'Verify', repo_roots: ['.'],
            contributions: [], challenges: [], review_report: null,
            verdict: 'approved', consensus: true, dissent: [], status: 'completed',
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    vi.stubGlobal('fetch', fetchMock);
    const metrics = await guffApi.metrics();
    expect(metrics.roles.developer).toBe('qwen');

    const review = await guffApi.review({ target: '.' });
    expect(review.approved).toBe(true);

    const council = await guffApi.runCouncil({
      goal: 'Verify',
      include_live_frame: true,
      live_monitor: 0,
    });
    const verdict = 'verdict' in council ? council.verdict : council.session?.verdict;
    expect(verdict).toBe('approved');
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('/api/guff/council'),
      expect.objectContaining({
        method: 'POST',
        body: expect.stringContaining('"include_live_frame":true'),
      }),
    );
  });
});
