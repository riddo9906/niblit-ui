import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const storage = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => values.set(key, value),
    removeItem: (key: string) => values.delete(key),
    clear: () => values.clear(),
  };
};

beforeEach(() => {
  vi.resetModules();
  vi.stubGlobal('localStorage', storage());
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe('api origin resolution', () => {
  it('uses the same-origin proxy when the page is a remote https mirror', async () => {
    vi.stubGlobal('window', {
      location: {
        protocol: 'https:',
        hostname: 'niblit.example-tailnet.ts.net',
        origin: 'https://niblit.example-tailnet.ts.net:8443',
      },
    });
    const api = await import('../config/api');
    expect(api.getApiBaseUrl()).toBe('https://niblit.example-tailnet.ts.net:8443');
    expect(api.getCloudBaseUrl()).toBe('https://niblit.example-tailnet.ts.net:8443');
    expect(api.apiUrl('/health')).toBe('https://niblit.example-tailnet.ts.net:8443/health');
  });

  it('keeps loopback for a localhost desktop page', async () => {
    vi.stubGlobal('window', {
      location: { protocol: 'http:', hostname: '127.0.0.1', origin: 'http://127.0.0.1:5173' },
    });
    const api = await import('../config/api');
    expect(api.getApiBaseUrl()).toBe('http://127.0.0.1:8801');
    expect(api.getCloudBaseUrl()).toBe('http://127.0.0.1:8791');
  });

  it('does not treat a loopback https origin as a proxy', async () => {
    vi.stubGlobal('window', {
      location: { protocol: 'https:', hostname: 'localhost', origin: 'https://localhost:8443' },
    });
    const api = await import('../config/api');
    expect(api.getApiBaseUrl()).toBe('http://127.0.0.1:8801');
  });
});
