import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import {
  LiveDesktopProvider,
  useLiveDesktop,
  type LiveDesktopContextValue,
} from '../state/liveDesktopStore';

function harness(): LiveDesktopContextValue {
  let ctx: LiveDesktopContextValue | null = null;
  function Inspector() {
    ctx = useLiveDesktop();
    return null;
  }
  renderToStaticMarkup(
    createElement(
      MemoryRouter,
      null,
      createElement(LiveDesktopProvider, null, createElement(Inspector)),
    ),
  );
  if (!ctx) throw new Error('context was not captured');
  return ctx;
}

describe('live desktop control truth', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('reports a refusal by its code and never as sent', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          {
            ok: false,
            status: 423,
            json: async () => ({
              detail: {
                code: 'lease_required',
                message: "Active single-holder control lease required before 'input.click'",
              },
            }),
          } as Response,
        ),
      ),
    );

    const ctx = harness();
    const outcome = await ctx.sendControl('input.click', { x: 10, y: 10 });

    expect(outcome.accepted).toBe(false);
    expect(outcome.code).toBe('lease_required');
  });

  it('does not call an unobserved effect a success', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, verified: false, action: 'input.key' }),
          } as Response,
        ),
      ),
    );

    const ctx = harness();
    const outcome = await ctx.sendControl('input.key', { key: 'enter' });

    expect(outcome.accepted).toBe(false);
    expect(outcome.code).toBe('not_verified');
  });

  it('accepts only an answered action', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve(
          {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, verified: true, action: 'input.click' }),
          } as Response,
        ),
      ),
    );

    const ctx = harness();
    const outcome = await ctx.sendControl('input.click', { x: 10, y: 10 });

    expect(outcome.accepted, JSON.stringify(outcome)).toBe(true);
    expect(outcome.verified).toBe(true);
  });
});
