import { describe, expect, it } from 'vitest';
import configFactory from '../../vite.config';

const config = (configFactory as unknown as (env: { mode: string; command: string }) => {
  server: { proxy: Record<string, { bypass?: (req: { method?: string; url?: string }, res?: unknown, options?: unknown) => string | undefined }> };
})({ mode: 'test', command: 'serve' });
const bypass = config.server.proxy['/chat'].bypass!;

describe('/chat dev proxy', () => {
  it('serves index.html for browser page loads of /chat', () => {
    expect(bypass({ method: 'GET', url: '/chat' })).toBe('/index.html');
    expect(bypass({ method: 'GET', url: '/chat/' })).toBe('/index.html');
    expect(bypass({ method: 'GET', url: '/chat?prompt=hi' })).toBe('/index.html');
    expect(bypass({ method: 'HEAD', url: '/chat' })).toBe('/index.html');
  });

  it('keeps POST /chat and chat API paths on Core', () => {
    expect(bypass({ method: 'POST', url: '/chat' })).toBeUndefined();
    expect(bypass({ method: 'POST', url: '/chat/stream' })).toBeUndefined();
    expect(bypass({ method: 'GET', url: '/chat/research/abc' })).toBeUndefined();
    expect(bypass({ method: 'POST', url: '/chat/research/cancel' })).toBeUndefined();
  });
});
