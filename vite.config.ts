import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  // Keep the dev-server proxy aligned with the authoritative runtime ports.
  // 8080 is Freqtrade's UI and 8000 is not a Niblit service listener.
  const apiTarget = env.VITE_NIBLIT_API_URL || 'http://127.0.0.1:8801';
  const cloudTarget = env.VITE_NIBLIT_CLOUD_URL || 'http://127.0.0.1:8791';
  // The proxy target is always the MCS service. VITE_NIBLIT_MCS_URL sets the
  // client base (for example http://127.0.0.1:5180/mcs, so the page can ride
  // this proxy past MCS CORS); it must not steer the target, or the proxy
  // would call the dev server itself and serve HTML instead of JSON.
  const mcsTarget = 'http://127.0.0.1:8798';
  // Extra Host headers to accept. Behind a private gateway the dev server
  // sees the gateway host and rejects it unless it is listed here. No machine
  // identity is committed: supply it via NIBLIT_UI_ALLOWED_HOSTS.
  const extraAllowedHosts = (env.NIBLIT_UI_ALLOWED_HOSTS || '')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
  const output = process.env.NIBLIT_UI_DIST_DIR;
  // A browser page load (hard reload) of an app route must get the SPA
  // index.html, not a same-named API route on Core or Cloud. APIs keep going
  // to their services. App routes here: /chat, /market, /control, /memory,
  // /trading.
  const appRoutePaths = new Set([
    '/chat', '/chat/', '/market', '/market/', '/control', '/control/',
    '/memory', '/memory/', '/trading', '/trading/',
  ]);
  const appRouteBypass = (req: { method?: string; url?: string }) => {
    const method = (req.method || 'GET').toUpperCase();
    const path = (req.url || '').split('?')[0];
    if ((method === 'GET' || method === 'HEAD') && appRoutePaths.has(path)) {
      return '/index.html';
    }
    return undefined;
  };

  return {
    plugins: [react()],
    ...(output ? { build: { outDir: output, emptyOutDir: false }, cacheDir: process.env.NIBLIT_BUILD_WORK_DIR
      ? `${process.env.NIBLIT_BUILD_WORK_DIR}/vite-cache` : undefined } : {}),
    server: {
      port: Number(env.NIBLIT_UI_PORT || 5173),
      allowedHosts: ['localhost', '127.0.0.1', ...extraAllowedHosts],
      watch: {
        ignored: [
          '**/src-tauri/target/**',
          '**/target/**',
          '**/*.dll',
          '**/*.exe',
          '**/*.pdb',
          '**/*.rlib',
          '**/*.rmeta',
          '**/*.obj',
          '**/*.lib',
          '**/*.d',
        ],
        usePolling: true,
        interval: 1000,
      },
      proxy: {
        '/api': { target: apiTarget, changeOrigin: true },
        '/control': { target: apiTarget, changeOrigin: true, bypass: appRouteBypass },
        '/market': { target: apiTarget, changeOrigin: true, bypass: appRouteBypass },
        '/chat': { target: apiTarget, changeOrigin: true, bypass: appRouteBypass },
        '/health': { target: apiTarget, changeOrigin: true },
        '/memory': { target: apiTarget, changeOrigin: true, bypass: appRouteBypass },
        '/ws': { target: apiTarget, ws: true, changeOrigin: true },
        '/v1': { target: cloudTarget, changeOrigin: true },
        // Governed trading control (mode, approval, dispatch) lives on Cloud. The
        // Android mirror reaches it through this proxy; Cloud refuses a remote
        // caller without the service token, which the browser never holds.
        '/trading': { target: cloudTarget, changeOrigin: true, bypass: appRouteBypass },
        // Market Cognition System reads. Only the two API paths are proxied:
        // '/mcs' itself must stay the app route, and a dev client can send
        // VITE_NIBLIT_MCS_URL=/mcs to reach these same-origin paths.
        '/mcs/health': { target: mcsTarget, changeOrigin: true },
        '/mcs/view': { target: mcsTarget, changeOrigin: true },
      },
    },
  };
});
