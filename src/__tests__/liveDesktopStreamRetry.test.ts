import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  STREAM_RETRY_BASE_MS,
  STREAM_RETRY_MAX_DELAY_MS,
  STREAM_RETRY_MAX_MS,
  classifyStreamFailure,
  nextStreamRetryDelay,
} from '../state/liveDesktopStore';

const storeSource = readFileSync(
  fileURLToPath(new URL('../state/liveDesktopStore.tsx', import.meta.url)),
  'utf8',
);
const panelSource = readFileSync(
  fileURLToPath(new URL('../components/LiveDesktopPanel.tsx', import.meta.url)),
  'utf8',
);

describe('live desktop stream retry', () => {
  it('backs off exponentially and respects Retry-After', () => {
    expect(STREAM_RETRY_BASE_MS).toBe(1000);
    expect(nextStreamRetryDelay(0)).toBe(1000);
    expect(nextStreamRetryDelay(1)).toBe(2000);
    expect(nextStreamRetryDelay(2)).toBe(4000);
    expect(nextStreamRetryDelay(10)).toBe(STREAM_RETRY_MAX_MS);
    expect(nextStreamRetryDelay(0, 15000)).toBe(15000);
    expect(nextStreamRetryDelay(0, 999999)).toBe(STREAM_RETRY_MAX_DELAY_MS);
  });

  it('stops auto-retrying 401 and 503 with one clear message', () => {
    const unauthorized = classifyStreamFailure(401, { error: { message: 'Repeated security/limit block' } });
    expect(unauthorized.retryable).toBe(false);
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.message).not.toContain('Repeated security/limit block');
    expect(unauthorized.message).toContain('HTTP 401');
    expect(unauthorized.message).toContain('press Retry');

    const unavailable = classifyStreamFailure(503, { detail: 'Repeated security/limit block' });
    expect(unavailable.retryable).toBe(false);
    expect(unavailable.status).toBe(503);
    expect(unavailable.message).toContain('HTTP 503');
    expect(unavailable.message).not.toContain('Repeated security/limit block');
  });

  it('retries a busy single view slot using Retry-After and retries network loss', () => {
    const busy = classifyStreamFailure(429, { code: 'live_view_busy' }, '15');
    expect(busy.retryable).toBe(true);
    expect(busy.code).toBe('live_view_busy');
    expect(busy.retryAfterMs).toBe(15000);
    expect(nextStreamRetryDelay(0, busy.retryAfterMs)).toBe(15000);

    const offline = classifyStreamFailure(null, null);
    expect(offline.retryable).toBe(true);
    expect(offline.code).toBe('stream_unreachable');
  });

  it('treats a 200 stream probe as healthy and does not hammer the view slot', () => {
    expect(storeSource).toContain('response.ok && !contentType.includes(\'json\')');
    expect(storeSource).toContain('const failure = classifyStreamFailure(');
    expect(storeSource).toContain('response.status,');
    expect(storeSource).toContain('response.headers.get(\'retry-after\'),');
    expect(storeSource).toContain('scheduleStreamRetry(delay)');
    expect(storeSource).toContain('setStreamFailure(failure)');
    expect(storeSource).toContain('noteStreamLoaded');
    expect(panelSource).not.toContain('}, 800)');
    expect(panelSource).toContain('data-stream-failure={streamFailure.code}');
    expect(panelSource).toContain('<button type="button" onClick={retryStream}>Retry</button>');
  });
});
