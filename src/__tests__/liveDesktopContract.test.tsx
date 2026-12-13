import { describe, expect, it } from 'vitest';
import { normalizeOverlayState } from '../state/liveDesktopStore';

describe('live desktop overlay contract', () => {
  it('carries the app endpoints dict through unchanged', () => {
    const state = normalizeOverlayState({
      overlay_state: {
        active: true,
        mode: 'border_outline',
        target_type: 'monitor',
        monitor: 0,
        thickness_px: 4,
        color_hex: '#22d3ee',
        live_endpoints: {
          frame: '/api/v1/live/frame',
          stream: '/api/v1/live/stream',
        },
      },
    });

    expect(state).not.toBeNull();
    expect(state!.live_endpoints).toEqual({
      frame: '/api/v1/live/frame',
      stream: '/api/v1/live/stream',
    });
    expect(state!.mode).toBe('border_outline');
    expect(state!.target_type).toBe('monitor');
    expect(state!.thickness_px).toBe(4);
    expect(state!.resolved_bounds).toBeNull();
  });

  it('fills no mode, thickness or color the app did not send', () => {
    const state = normalizeOverlayState({ active: false });

    expect(state).not.toBeNull();
    expect(state!.mode).toBeUndefined();
    expect(state!.target_type).toBeUndefined();
    expect(state!.resolved_target_type).toBeUndefined();
    expect(state!.thickness_px).toBeUndefined();
    expect(state!.color_hex).toBeUndefined();
    expect(state!.live_endpoints).toBeUndefined();
    expect(state!.verified).toBeUndefined();
  });

  it('keeps an unset rect null and converts left/top/width/height', () => {
    const unset = normalizeOverlayState({ active: true, resolved_bounds: null });
    expect(unset!.resolved_bounds).toBeNull();

    const converted = normalizeOverlayState({
      active: true,
      resolved_bounds: { left: 1920, top: 0, width: 1280, height: 720 },
    });
    expect(converted!.resolved_bounds).toEqual({ x: 1920, y: 0, w: 1280, h: 720 });
  });
});
