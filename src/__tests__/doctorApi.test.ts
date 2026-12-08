import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { controlPlaneApi } from '../services/controlPlaneApi';
import { fetchRuntimeDoctor } from '../services/doctorApi';

describe('doctor & control plane diagnostic endpoints (controlPlaneApi)', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('fetches the live runtime doctor report from Core without changing it', async () => {
    const report = {
      schema: 'niblit.runtime-doctor/1',
      config_revision: 'r23.5',
      status: 'not_ready',
      dependency_order: ['cloud', 'core'],
      dependencies: [],
      managed_services: [{
        service: 'cloud', required: true, recorded_pid: 9676, listener_pid: 680,
        identity_ok: false, identity_reason: 'pid_or_listener_mismatch',
        port: 8791, health: true, health_url: 'http://127.0.0.1:8791/health',
      }],
      failures: ['cloud(identity:pid_or_listener_mismatch)'],
      observed_at: '2026-12-01T18:00:00Z',
    };
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify(report), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }));
    await expect(fetchRuntimeDoctor()).resolves.toEqual(report);
    const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toContain('/control/doctor');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('surfaces Core doctor HTTP errors instead of returning a fake healthy report', async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({
      detail: { code: 'runtime_doctor_unavailable', detail: 'supervisor unavailable' },
    }), { status: 503, headers: { 'Content-Type': 'application/json' } }));
    await expect(fetchRuntimeDoctor()).rejects.toThrow('supervisor unavailable');
  });

  it('requests /control/listeners and returns active listener rows', async () => {
    const listenersPayload = {
      listeners: [
        { host: '127.0.0.1', port: 8801, pid: 14288 },
        { host: '127.0.0.1', port: 8791, pid: 680 },
      ],
    };
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(listenersPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const result = await controlPlaneApi.listeners();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl] = fetchMock.mock.calls[0] as [string, RequestInit?];
    expect(calledUrl).toContain('/control/listeners');
    expect(result.listeners).toHaveLength(2);
    expect(result.listeners[0]).toEqual({ host: '127.0.0.1', port: 8801, pid: 14288 });
  });

  it('reads /control/providers and keeps the manager-reported flags', async () => {
    const providerReport = {
      contract: 'niblit.control-api/1',
      active: 'qwen',
      providers: [
        { provider: 'qwen', available: true, reason: null, model: 'qwen3-8b' },
        { provider: 'ruflo', available: false, reason: 'unavailable', model: null },
      ],
      available: 1,
      total: 2,
      probed_at: '2026-12-02T00:00:00Z',
    };
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(providerReport), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const result = await controlPlaneApi.providers();
    const [calledUrl] = fetchMock.mock.calls[0] as [string, RequestInit?];
    expect(calledUrl).toContain('/control/providers');
    expect(result.active).toBe('qwen');
    expect(result.providers.find((entry) => entry.provider === 'ruflo')).toMatchObject({
      available: false,
      reason: 'unavailable',
    });
  });

  it('posts /control/architecture/verify to run architecture doctor verification', async () => {
    const verifyPayload = {
      counts: { services: 6, layers: 4 },
      total: 10,
      verified_at: '2026-12-01T18:05:00Z',
    };
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify(verifyPayload), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const result = await controlPlaneApi.verifyArchitecture();
    const [calledUrl, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(calledUrl).toContain('/control/architecture/verify');
    expect(init.method).toBe('POST');
    expect(result.total).toBe(10);
  });

  it('probes a service via /control/services/:id/probe and surfaces backend error detail on failure', async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: 'Service probe rejected: listener PID mismatch' }), {
        status: 409,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await expect(controlPlaneApi.serviceAction('cloud', 'probe')).rejects.toThrow(
      'Service probe rejected: listener PID mismatch',
    );
  });
});
