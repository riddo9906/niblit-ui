import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  LiveDesktopProvider,
  normalizeOverlayState,
  useLiveDesktop,
  type OverlayState,
} from '../state/liveDesktopStore';
import LiveDesktopPanel from '../components/LiveDesktopPanel';

function renderAtRoute(path: string, child?: React.ReactNode) {
  return renderToStaticMarkup(
    createElement(
      MemoryRouter,
      { initialEntries: [path] },
      createElement(
        LiveDesktopProvider,
        null,
        child ??
          createElement(
            Routes,
            null,
            createElement(Route, { path: '*', element: createElement(LiveDesktopPanel) }),
          ),
      ),
    ),
  );
}

describe('Hybrid LiveDesktopPanel across routes', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.includes('/api/ndc/live/state')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              displays: { monitors: [{ index: 0, left: 0, top: 0, width: 1920, height: 1080 }] },
              state: { status: { permissions: { level: 2 } } },
            }),
          } as Response);
        }
        if (url.includes('/api/ndc/live/overlay')) {
          const payload: { overlay_state: OverlayState } = {
            overlay_state: {
              active: true,
              mode: 'pip',
              target_type: 'stage',
              resolved_target_type: 'stage',
              monitor: 0,
              thickness_px: 3,
              color_hex: '#22d3ee',
              keep_live_viewport_anchored: true,
              bounds: { left: 0, top: 0, width: 1920, height: 1080 },
              resolved_bounds: { x: 0, y: 0, w: 1920, h: 1080 },
              live_endpoints: ['/api/ndc/live/state', '/api/ndc/live/overlay'],
              verified: true,
            },
          };
          return Promise.resolve({
            ok: true,
            json: async () => payload,
          } as Response);
        }
        if (url.includes('/api/ndc/live/control')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ status: 'ok', method: init?.method }),
          } as Response);
        }
        return Promise.resolve({ ok: true, json: async () => ({}) } as Response);
      }),
    );
  });

  it('renders docked Live Remote Desktop on /desktop and hides floating overlay when inactive off /desktop', () => {
    const desktopHtml = renderAtRoute('/desktop');
    expect(desktopHtml).toContain('Live Remote Desktop');
    expect(desktopHtml).toContain('Start Live');
    expect(desktopHtml).toContain('PiP Overlay: ON');
    expect(desktopHtml).toContain('Full View');

    const offRouteHtml = renderAtRoute('/search');
    expect(offRouteHtml).toBe('');
  });

  it('exposes overlayState and syncOverlayState from LiveDesktopProvider', () => {
    let observedOverlayState: OverlayState | null | undefined;
    let hasSyncFn = false;

    function Consumer() {
      const ctx = useLiveDesktop();
      observedOverlayState = ctx.overlayState;
      hasSyncFn = typeof ctx.syncOverlayState === 'function';
      return createElement('span', null, `${ctx.keepInFront}:${ctx.stayOnFeed}:${ctx.fps}`);
    }

    const html = renderAtRoute('/desktop', createElement(Consumer));
    // Window pinning and stage refocus are opt-in, and live defaults to 60 FPS.
    expect(html).toContain('false:false:60');
    expect(observedOverlayState).toBeNull();
    expect(hasSyncFn).toBe(true);
  });

  it('renders stage-anchored border outline controls with free-app defaults and 60 FPS choices', () => {
    const html = renderAtRoute('/desktop');
    expect(html).toContain('Border Overlay: ON');
    expect(html).toContain('Keep in Front: OFF');
    expect(html).toContain('Stay on Feed: OFF');
    expect(html).toContain('Direct Keys: ON');
    expect(html).toContain('value="60" selected');
    expect(html).toContain('30 FPS');
    expect(html).toContain('15 FPS');
    expect(html).toContain('data-testid="live-desktop-stage"');
    expect(html).toContain('data-overlay-active="false"');
    expect(html).toContain('data-stage-anchored="true"');
  });

  it('normalizes legacy bounds and live_endpoints in normalizeOverlayState', () => {
    const normalized = normalizeOverlayState({
      overlay_state: {
        active: true,
        target_type: 'window',
        bounds: { left: 120, top: 64, width: 1280, height: 720 },
        live_endpoints: { frame: '/api/v1/live/frame', stream: '/api/v1/live/stream' },
      },
    });
    // The app owns the values. Only what it sent is present.
    expect(normalized).toEqual({
      active: true,
      target_type: 'window',
      bounds: { left: 120, top: 64, width: 1280, height: 720 },
      resolved_bounds: { x: 120, y: 64, w: 1280, h: 720 },
      live_endpoints: { frame: '/api/v1/live/frame', stream: '/api/v1/live/stream' },
    });
    // No fabricated mode, thickness, colour, monitor, hwnd or verification.
    expect(normalized!.mode).toBeUndefined();
    expect(normalized!.thickness_px).toBeUndefined();
    expect(normalized!.color_hex).toBeUndefined();
    expect(normalized!.monitor).toBeUndefined();
    expect(normalized!.hwnd).toBeUndefined();
    expect(normalized!.verified).toBeUndefined();
    expect(normalized!.resolved_target_type).toBeUndefined();

    // A legacy list of endpoints is still accepted, without empty entries.
    const legacy = normalizeOverlayState({
      overlay_state: {
        active: true,
        live_endpoints: ['/api/ndc/live/state', '', '/api/ndc/live/overlay'],
      },
    });
    expect(legacy!.live_endpoints).toEqual(['/api/ndc/live/state', '/api/ndc/live/overlay']);

    // An unset rect is null, not a zero rect.
    const unset = normalizeOverlayState({ overlay_state: { active: true } });
    expect(unset!.resolved_bounds).toBeNull();
    expect(unset!.bounds).toBeNull();

    expect(normalizeOverlayState({ active: 'yes' })).toBeNull();
  });

  it('supports viewport-scoped zoom/collapse and multi-monitor coordinate mapping without parent window minimize', () => {
    let ctxRef: ReturnType<typeof useLiveDesktop> | null = null;
    function Inspector() {
      ctxRef = useLiveDesktop();
      return null;
    }
    const html = renderAtRoute('/desktop');
    renderAtRoute('/desktop', createElement(Inspector));
    expect(ctxRef).not.toBeNull();
    // The live stage starts unzoomed and expanded; zoom and collapse stay in
    // the embedded viewport and never minimize the parent application window.
    expect(ctxRef!.viewportTransform).toEqual({
      zoom: 1,
      panX: 0,
      panY: 0,
      collapsed: false,
    });
    expect(typeof ctxRef!.setViewportZoom).toBe('function');
    expect(typeof ctxRef!.setViewportPan).toBe('function');
    expect(typeof ctxRef!.toggleViewportCollapsed).toBe('function');
    expect(html).toContain('data-viewport-zoom="1"');
    expect(html).toContain('data-viewport-collapsed="false"');

    const mockImg = {
      naturalWidth: 1920,
      naturalHeight: 1080,
      getBoundingClientRect: () => ({
        left: 100,
        top: 50,
        width: 800,
        height: 450,
      }),
    } as unknown as HTMLImageElement;

    const pt = ctxRef!.mapClientToScreen(500, 275, mockImg, {
      zoom: 1,
      panX: 0,
      panY: 0,
      collapsed: false,
    });
    expect(pt).toEqual({ x: 960, y: 540 });

    // Zooming into the left quarter maps to the same desktop pixel the zoomed
    // picture shows, and pan shifts the mapped desktop point with it.
    expect(
      ctxRef!.mapClientToScreen(300, 275, mockImg, {
        zoom: 2,
        panX: 0,
        panY: 0,
        collapsed: false,
      }),
    ).toEqual({ x: 720, y: 540 });
    expect(
      ctxRef!.mapClientToScreen(300, 275, mockImg, {
        zoom: 2,
        panX: 0.1,
        panY: 0,
        collapsed: false,
      }),
    ).toEqual({ x: 528, y: 540 });
  });
});
