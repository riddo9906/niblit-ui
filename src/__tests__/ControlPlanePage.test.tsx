import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import ControlPlanePage, { CanonicalModelTable } from '../pages/ControlPlanePage';
import { parseCanonicalModelList } from '../services/niblitApi';

describe('ControlPlanePage render', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/v1/inference/models')) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              schema: 'niblit.model-list/1',
              object: 'list',
              data: [
                { id: 'qwen2.5-coder-3b', object: 'model', owned_by: 'niblit' },
                { id: 'llama3.2-1b', object: 'model', owned_by: 'niblit' },
              ],
              local_cloud_available: true,
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } },
          ),
        );
      }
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
    expect(html).toContain('Core model list');
    expect(html).toContain('GGUF models');
    expect(html).toContain('Cognitive roles');
  });
});

describe('canonical model list adapter', () => {
  const payload = {
    schema: 'niblit.model-list/1',
    object: 'list',
    data: [
      { id: 'qwen2.5-coder-3b', object: 'model', created: 1797440512, owned_by: 'niblit' },
      { id: 'qwen2.5-0.5b', object: 'model', created: 1797440512, owned_by: 'niblit' },
      { id: 'llama3.2-1b', object: 'model', created: 1797440512, owned_by: 'niblit' },
      { id: 'qwen2.5-0.5b-behaviour', object: 'model', created: 1797440512, owned_by: 'niblit' },
    ],
    local_cloud_available: true,
  };

  it('parses the Core niblit.model-list/1 payload and renders model ids', () => {
    const parsed = parseCanonicalModelList(payload);
    expect(parsed.schema).toBe('niblit.model-list/1');
    expect(parsed.data.map((model) => model.id)).toEqual([
      'qwen2.5-coder-3b',
      'qwen2.5-0.5b',
      'llama3.2-1b',
      'qwen2.5-0.5b-behaviour',
    ]);
    const html = renderToStaticMarkup(<CanonicalModelTable payload={parsed} />);
    for (const id of parsed.data.map((model) => model.id)) expect(html).toContain(id);
    expect(html).toContain('Core canonical model list');
  });

  it('rejects a payload with an unexpected schema', () => {
    expect(() => parseCanonicalModelList({ ...payload, schema: 'other/1' })).toThrow(
      'Unexpected model-list schema: other/1',
    );
  });

  it('rejects a payload without a data array', () => {
    expect(() => parseCanonicalModelList({ schema: 'niblit.model-list/1', object: 'list' })).toThrow(
      'Core model list response has no data array.',
    );
  });
});
