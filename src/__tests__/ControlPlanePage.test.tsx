import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ControlPlanePage from '../pages/ControlPlanePage';

describe('ControlPlanePage render', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/control/models')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              models: [
                {
                  model_id: 'qwen3:8b',
                  display_name: 'Qwen 3 8B',
                  path: 'D:/models/ollama/qwen3-8b',
                  size_bytes: 5200000000,
                  size_human: '4.8 GiB',
                  sha256: null,
                  architecture: 'qwen3',
                  quantisation: 'Q4_K_M',
                  context_length: 32768,
                  parameter_count: 8000000000,
                  enabled: true,
                  loaded: true,
                  exists: true,
                  last_error: null,
                  last_loaded_at: null,
                },
              ],
              roles: {
                reasoner: {
                  description: 'Primary reasoning role',
                  model_id: 'qwen3:8b',
                  model_name: 'Qwen 3 8B',
                  resolved: true,
                  updated_at: null,
                },
              },
              runtime: { available: true },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/control/services')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              services: [],
              healthy: 0,
              listening: 0,
              offline: 0,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/control/capabilities')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              capabilities: [],
              available: 0,
              enabled: 0,
              unavailable: [],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/control/architecture')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              layers: {},
              catalogue: [],
              last_verification: { verified: true },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
      if (url.includes('/control/audit')) {
        return Promise.resolve(
          new Response(JSON.stringify({ entries: [] }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({}), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('renders control plane sections, tabs, and verification trigger', () => {
    const html = renderToStaticMarkup(<ControlPlanePage />);
    expect(html).toContain('Control plane');
    expect(html).toContain('Verify architecture');
    expect(html).toContain('Models');
    expect(html).toContain('Services');
    expect(html).toContain('Capabilities');
    expect(html).toContain('Architecture');
    expect(html).toContain('Audit');
    expect(html).toContain('Doctor');
    expect(html).toContain('MCP');
    expect(html).toContain('GGUF models');
    expect(html).toContain('Cognitive roles');
  });
});
