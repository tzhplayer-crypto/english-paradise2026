import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';

const PRODUCTION_API_BASE_URL = 'https://english-paradise-api.tzhplayer6.workers.dev';

export default defineConfig(({command, mode}) => {
  const buildId =
    command === 'build'
      ? `ep-${new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14)}`
      : 'dev';

  const rawApiBase = (process.env.VITE_API_BASE_URL || '').trim();
  const isLoopbackApiBase =
    /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?(\/|$)/i.test(rawApiBase);
  const useSameOriginInDev =
    command === 'serve' &&
    !isLoopbackApiBase &&
    (process.env.DISABLE_HMR === 'true' || Boolean(rawApiBase));
  const useDefaultProdApiBase =
    command === 'build' && mode === 'production' && !rawApiBase;

  const defineConfigEntries: Record<string, string> = {
    __APP_BUILD_VERSION__: JSON.stringify(buildId),
    ...(useSameOriginInDev
      ? {'import.meta.env.VITE_API_BASE_URL': JSON.stringify('')}
      : useDefaultProdApiBase
        ? {'import.meta.env.VITE_API_BASE_URL': JSON.stringify(PRODUCTION_API_BASE_URL)}
        : {}),
  };

  return {
    define: defineConfigEntries,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'emit-app-version-and-sw-stamp',
        configureServer(server) {
          server.middlewares.use('/version.json', (_req, res) => {
            res.setHeader('Content-Type', 'application/json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
            res.end(JSON.stringify({buildId, builtAt: new Date().toISOString()}));
          });
        },
        closeBundle(error?: Error): void {
          if (error || command !== 'build') return;
          const distDir = path.resolve(__dirname, 'dist');
          if (!fs.existsSync(distDir)) return;

          // Emit /version.json so installed PWAs detect fresh deployments cleanly
          fs.writeFileSync(
            path.join(distDir, 'version.json'),
            JSON.stringify({buildId, builtAt: new Date().toISOString()}, null, 2),
            'utf8'
          );

          // Stamp service-worker.js with the current build ID so every release triggers a byte-distinct SW update
          const swPath = path.join(distDir, 'service-worker.js');
          if (fs.existsSync(swPath)) {
            const rawSw = fs.readFileSync(swPath, 'utf8');
            const stampedSw = rawSw.replace('__EP_SW_BUILD_VERSION__', buildId);
            fs.writeFileSync(swPath, stampedSw, 'utf8');
          }
        },
      },
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
