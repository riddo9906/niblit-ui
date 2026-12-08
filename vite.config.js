var __assign = (this && this.__assign) || function () {
    __assign = Object.assign || function(t) {
        for (var s, i = 1, n = arguments.length; i < n; i++) {
            s = arguments[i];
            for (var p in s) if (Object.prototype.hasOwnProperty.call(s, p))
                t[p] = s[p];
        }
        return t;
    };
    return __assign.apply(this, arguments);
};
import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
export default defineConfig(function (_a) {
    var mode = _a.mode;
    var env = loadEnv(mode, process.cwd(), '');
    // Keep the dev-server proxy aligned with the authoritative runtime ports.
    // 8080 is Freqtrade's UI and 8000 is not a Niblit service listener.
    var apiTarget = env.VITE_NIBLIT_API_URL || 'http://127.0.0.1:8801';
    var cloudTarget = env.VITE_NIBLIT_CLOUD_URL || 'http://127.0.0.1:8791';
    // Extra Host headers to accept, from NIBLIT_UI_ALLOWED_HOSTS. No machine
    // identity is committed: supply the gateway host through the environment.
    var extraAllowedHosts = (env.NIBLIT_UI_ALLOWED_HOSTS || '').split(',').map(function (host) { return host.trim(); }).filter(Boolean);
    var output = process.env.NIBLIT_UI_DIST_DIR;
    return __assign(__assign({ plugins: [react()] }, (output ? { build: { outDir: output, emptyOutDir: false }, cacheDir: process.env.NIBLIT_BUILD_WORK_DIR
            ? "".concat(process.env.NIBLIT_BUILD_WORK_DIR, "/vite-cache") : undefined } : {})), { server: {
            port: Number(env.NIBLIT_UI_PORT || 5173),
            allowedHosts: ['localhost', '127.0.0.1'].concat(extraAllowedHosts),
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
                '/control': { target: apiTarget, changeOrigin: true },
                '/market': { target: apiTarget, changeOrigin: true },
                '/chat': { target: apiTarget, changeOrigin: true },
                '/health': { target: apiTarget, changeOrigin: true },
                '/memory': { target: apiTarget, changeOrigin: true },
                '/ws': { target: apiTarget, ws: true, changeOrigin: true },
                '/v1': { target: cloudTarget, changeOrigin: true },
                // Governed trading control (mode, approval, dispatch) lives on Cloud. The
                // Android mirror reaches it through this proxy; Cloud refuses a remote
                // caller without the service token, which the browser never holds.
                '/trading': { target: cloudTarget, changeOrigin: true },
            },
        } });
});
