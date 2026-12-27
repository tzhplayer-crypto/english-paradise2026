import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { randomUUID } from 'node:crypto';
import fs from 'fs';
import path from 'path';
import { defineConfig } from 'vite';

const PRODUCTION_API_BASE_URL = 'https://english-paradise-api.tzhplayer6.workers.dev';

export default defineConfig(({ command, mode }) => {
  const buildId = command === 'build' ? `ep-${Date.now()}-${randomUUID()}` : 'dev';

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
      ? { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify('') }
      : useDefaultProdApiBase
        ? { 'import.meta.env.VITE_API_BASE_URL': JSON.stringify(PRODUCTION_API_BASE_URL) }
        : {}),
  };

  return {
    define: defineConfigEntries,
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(): void {
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');

          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
      {
        name: 'english-paradise-pwa-version',
        apply: 'build',
        closeBundle(): void {
          const distDir = path.resolve(__dirname, 'dist');
          const swPath = path.join(distDir, 'service-worker.js');

          if (!fs.existsSync(swPath)) {
            throw new Error('PWA version generation failed: dist/service-worker.js is missing.');
          }

          const swContent = fs.readFileSync(swPath, 'utf8');
          const placeholder = '__EP_SW_BUILD_VERSION__';

          if (!swContent.includes(placeholder)) {
            throw new Error('PWA version generation failed: Service Worker version placeholder is missing.');
          }

          fs.writeFileSync(swPath, swContent.replaceAll(placeholder, buildId), 'utf8');

          fs.writeFileSync(
            path.join(distDir, 'version.json'),
            `${JSON.stringify({ buildId }, null, 2)}\n`,
            'utf8'
          );

          console.log(`[English Paradise] PWA build version: ${buildId}`);
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      hmr: process.env.DISABLE_HMR !== 'true',
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
