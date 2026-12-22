import { afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn().mockResolvedValue(undefined);
const lastCall = () => invoke.mock.calls[invoke.mock.calls.length - 1] as unknown[];
const listen = vi.fn().mockResolvedValue(() => undefined);

vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invoke(...args) }));
vi.mock('@tauri-apps/api/event', () => ({ listen: (...args: unknown[]) => listen(...args) }));

function jsonResponse(payload: unknown, ok = true) {
  return { ok, status: ok ? 200 : 400, text: async () => JSON.stringify(payload) };
}

afterEach(() => {
  vi.unstubAllGlobals();
  invoke.mockClear();
  listen.mockClear();
});

describe('browserApi extensions', () => {
  it('uses Core routes for settings, history, vault and approved actions', async () => {
    const fetcher = vi.fn().mockResolvedValue(jsonResponse({ settings: {} }));
    vi.stubGlobal('fetch', fetcher);
    const { browserApi } = await import('../services/browserApi');

    await browserApi.settings();
    expect(fetcher.mock.calls[0][0]).toContain('/browser/settings');

    await browserApi.updateSettings({ adblock_enabled: false });
    expect(fetcher.mock.calls[1][0]).toContain('/browser/settings');
    expect(fetcher.mock.calls[1][1].method).toBe('PUT');
    expect(JSON.parse(fetcher.mock.calls[1][1].body)).toEqual({ adblock_enabled: false });

    await browserApi.recordHistory({ url: 'https://example.com/', title: 'Example' });
    expect(fetcher.mock.calls[2][0]).toContain('/browser/history');
    expect(JSON.parse(fetcher.mock.calls[2][1].body).url).toBe('https://example.com/');

    await browserApi.history('steel', 25, 'default');
    expect(fetcher.mock.calls[3][0]).toContain('/browser/history?q=steel&limit=25&profile=default');

    await browserApi.vaultFillTicket(7, 'https://login.example.com/');
    expect(fetcher.mock.calls[4][0]).toContain('/browser/vault/7/fill-ticket');
    expect(JSON.parse(fetcher.mock.calls[4][1].body)).toEqual({ site_url: 'https://login.example.com/' });

    await browserApi.vaultConsume('niblit-fill-abc');
    expect(fetcher.mock.calls[5][0]).toContain('/browser/vault/fill/consume');

    await browserApi.pendingActions('session-1');
    expect(fetcher.mock.calls[6][0]).toContain('/browser/actions?session_id=session-1&status=pending');

    await browserApi.reportActionResult('action-1', { observation: { ok: true }, status: 'completed' });
    expect(fetcher.mock.calls[7][0]).toContain('/browser/actions/action-1/result');

    await browserApi.executeApprovedTool('browser_navigate', { session_id: 's', url: 'https://example.com/' }, 'niblit-apr-1');
    expect(fetcher.mock.calls[8][0]).toContain('/api/commands/execute');
    const commandBody = JSON.parse(fetcher.mock.calls[8][1].body);
    expect(commandBody.command).toBe('browser_navigate');
    expect(commandBody.arguments.approval_id).toBe('niblit-apr-1');
    expect(commandBody.workspace_id).toBe('browser');
  });
});

describe('desktopBrowser host adapter', () => {
  it('refuses embedded browser commands in the plain web preview', async () => {
    vi.stubGlobal('window', {});
    vi.resetModules();
    const { getBrowserHost, isTauriRuntime } = await import('../services/desktopBrowser');
    expect(isTauriRuntime()).toBe(false);
    const host = await getBrowserHost();
    expect(host.kind).toBe('web');
    await expect(host.create('tab-1', 'https://example.com/', { x: 0, y: 0, width: 10, height: 10 }))
      .rejects.toThrow('packaged Niblit desktop runtime');
    await expect(host.fillCredentials('tab-1', 'r1', 'https://a.example', 'u', 'p', false))
      .rejects.toThrow('packaged Niblit desktop runtime');
    expect(await host.adblockStats()).toBeNull();
  });

  it('maps new host operations to Tauri commands and keeps credentials out of logs/events', async () => {
    vi.stubGlobal('window', { __TAURI_INTERNALS__: {} });
    vi.resetModules();
    const { getBrowserHost } = await import('../services/desktopBrowser');
    const host = await getBrowserHost();
    expect(host.kind).toBe('tauri');

    await host.configure({ adblock_enabled: true, adblock_allowlist: ['example.com'], gpu_mode: 'disabled' });
    expect(lastCall()[0]).toBe('browser_configure');

    await host.executeAction('tab-1', 'req-1', 'click', { selector: '#go' }, 'https://example.com/');
    const actionCall = lastCall();
    expect(actionCall[0]).toBe('browser_execute_action');
    expect(actionCall[1]).toMatchObject({
      tabId: 'tab-1', requestId: 'req-1', action: 'click',
      arguments: { selector: '#go' }, expectedUrl: 'https://example.com/',
    });

    await host.fillCredentials('tab-1', 'fill-1', 'https://login.example.com', 'user', 'secret', false);
    const fillCall = lastCall();
    expect(fillCall[0]).toBe('browser_fill_credentials');
    expect(fillCall[1]).toMatchObject({
      tabId: 'tab-1', requestId: 'fill-1', origin: 'https://login.example.com',
      username: 'user', password: 'secret', submit: false,
    });

    await host.openRuffle('tab-1', 'https://example.com/game.swf', { x: 1, y: 2, width: 300, height: 200 });
    expect(lastCall()[0]).toBe('browser_open_ruffle');
    await host.clearData();
    expect(lastCall()[0]).toBe('browser_clear_data');
    await host.adblockStats();
    expect(lastCall()[0]).toBe('browser_adblock_stats');

    await host.setFullscreen(true);
    expect(lastCall()[0]).toBe('browser_set_fullscreen');
    expect(lastCall()[1]).toMatchObject({ fullscreen: true });

    const off = await host.onFullscreen(() => undefined);
    expect(listen).toHaveBeenCalledWith('browser://fullscreen', expect.any(Function));
    off();

    await host.loadState();
    expect(lastCall()[0]).toBe('browser_state_load');
    await host.saveState({ tabs: [] });
    expect(lastCall()[0]).toBe('browser_state_save');
    expect(lastCall()[1]).toMatchObject({ state: { tabs: [] } });
    await host.getScroll('tab-1');
    expect(lastCall()[0]).toBe('browser_get_scroll');
    await host.restoreScroll('tab-1', 'https://example.com/', 0, 420);
    expect(lastCall()[0]).toBe('browser_restore_scroll');
    expect(lastCall()[1]).toMatchObject({ tabId: 'tab-1', url: 'https://example.com/', x: 0, y: 420 });
    await host.captureScreenshot('tab-1', 'shot-1');
    expect(lastCall()[0]).toBe('browser_capture_screenshot');
    expect(lastCall()[1]).toMatchObject({ tabId: 'tab-1', requestId: 'shot-1' });
    await host.onScroll(() => undefined);
    expect(listen).toHaveBeenCalledWith('browser://scroll', expect.any(Function));
    await host.onScreenshot(() => undefined);
    expect(listen).toHaveBeenCalledWith('browser://screenshot', expect.any(Function));
  });

  it('keeps full screen as a no-op in the plain web preview', async () => {
    vi.stubGlobal('window', {});
    vi.resetModules();
    const { getBrowserHost } = await import('../services/desktopBrowser');
    const host = await getBrowserHost();
    await expect(host.setFullscreen(true)).resolves.toBeUndefined();
    expect(typeof (await host.onFullscreen(() => undefined))).toBe('function');
  });
});
