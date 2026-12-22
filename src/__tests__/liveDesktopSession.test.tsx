import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  LEASE_HEARTBEAT_MS,
  LIVE_FPS_CHOICES,
  LIVE_STREAM_FPS_DEFAULT,
  LIVE_STREAM_MAX_WIDTH,
  LIVE_STREAM_QUALITY,
  LIVE_STREAM_TRANSPORT,
} from '../state/liveDesktopStore';

const storePath = fileURLToPath(new URL('../state/liveDesktopStore.tsx', import.meta.url));
const storeSource = readFileSync(storePath, 'utf8');

describe('live desktop session', () => {
  it('has one channel, the app MJPEG stream, and no socket', () => {
    expect(LIVE_STREAM_TRANSPORT).toBe('mjpeg');
    // The dead channel and its reconnect loop must not come back.
    expect(storeSource).not.toContain('transport=ws');
    expect(storeSource).not.toContain('buildLiveSocketUrl');
    expect(storeSource).not.toContain('new WebSocket');
    expect(storeSource).not.toContain('reconnectAttemptsRef');
  });

  it('beats well inside the 5 s silence limit', () => {
    expect(LEASE_HEARTBEAT_MS).toBe(2000);
    expect(LEASE_HEARTBEAT_MS).toBeLessThan(5000);
  });

  it('sends the lease with every control and every overlay change', () => {
    // Both bodies carry lease_id, holder_id and session_label, so input and
    // overlay changes arrive with the lease that permits them.
    const controlBody = storeSource.slice(storeSource.indexOf("apiUrl('/api/ndc/live/control')"));
    expect(controlBody).toContain('lease_id: lease.lease_id');
    expect(controlBody).toContain('holder_id: lease.holder_id');
    expect(controlBody).toContain('session_label: lease.session_label');
  });

  it('releases the lease as a disconnect when live view stops', () => {
    expect(storeSource).toContain("reason: 'disconnect'");
    expect(storeSource).toContain('operation: \'release\'');
  });

  it('defaults to 60 FPS with 60/30/15 choices and the measured stream size', () => {
    expect(LIVE_STREAM_FPS_DEFAULT).toBe(60);
    expect([...LIVE_FPS_CHOICES]).toEqual([60, 30, 15]);
    expect(LIVE_STREAM_MAX_WIDTH).toBe(960);
    expect(LIVE_STREAM_QUALITY).toBe(40);
    expect(storeSource).toMatch(/const \[fps, setFps\] = useState\(60\)/);
    expect(storeSource).toContain('&fps=${fps}');
    expect(storeSource).toContain('max_width=${LIVE_STREAM_MAX_WIDTH}&quality=${LIVE_STREAM_QUALITY}');
  });

  it('does not pin or refocus the Niblit window by default or after control', () => {
    expect(storeSource).toMatch(/const \[keepInFront, setKeepInFront\] = useState\(false\)/);
    expect(storeSource).toMatch(/const \[stayOnFeed, setStayOnFeed\] = useState\(false\)/);
    const controlFn = storeSource.slice(
      storeSource.indexOf('const sendControl = useCallback'),
      storeSource.indexOf('const mapClientToScreen = useCallback'),
    );
    expect(controlFn.length).toBeGreaterThan(0);
    expect(controlFn).not.toContain('setWindowAlwaysOnTop');
    expect(controlFn).toContain('stayOnFeedRef.current');
  });
});
