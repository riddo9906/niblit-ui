import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import DeveloperPage from '../pages/DeveloperPage';

describe('DeveloperPage', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/control/services')) return Promise.resolve(new Response(JSON.stringify({
        services: [{ service_id: 'core', display_name: 'Niblit Core', kind: 'core', host: '127.0.0.1', port: 8801,
          health_path: '/health', state: 'ready', detail: 'Core is serving', latency_ms: 2, pid: 1, managed: true, command: [], probed_at: 'now' }],
        healthy: 1, listening: 1, offline: 0,
      }), { status: 200 }));
      if (url.includes('/control/mcp/status')) return Promise.resolve(new Response(JSON.stringify({
        gateway_url: 'http://127.0.0.1:8794/mcp', gateway_state: 'healthy', configured_process_profile: 'desktop',
        configured_tool_count: 3, live_tool_count: null, live_tool_count_state: 'not_verified_without_authenticated_tools_list',
        connected_sessions: { state: 'not_observable', detail: 'No session registry' },
      }), { status: 200 }));
      if (url.includes('/api/status')) return Promise.resolve(new Response(JSON.stringify({ runtime: {
        runtime_mode: 'observe', active_provider: 'local', inference_route: { backend_url: 'http://127.0.0.1:8791' },
      } }), { status: 200 }));
      if (url.includes('/api/tasks')) return Promise.resolve(new Response(JSON.stringify({ contract: 'niblit.agent-task/1', tasks: [] }), { status: 200 }));
      return Promise.resolve(new Response(JSON.stringify({}), { status: 200 }));
    });
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('renders read-only runtime and MCP observations without inventing client sessions', () => {
    const html = renderToStaticMarkup(<DeveloperPage />);
    expect(html).toContain('Developer execution plane');
    expect(html).toContain('Live observations');
    expect(html).toContain('does not execute changes');
    expect(html).toContain('Node inventory only');
    expect(html).not.toContain('Approve');
    expect(html).not.toContain('Execute');
    expect(html).not.toContain('connected clients');
  });
});
