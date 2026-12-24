import { loadEnv } from 'vite';
import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ mode }) => ({
  base: loadEnv(mode, '.', '').BASE_PATH || '/',
  plugins: [
    VitePWA({
      registerType: 'prompt',
      workbox: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,webmanifest,bin,json,mp3}'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
      manifest: {
        name: 'AulaBot',
        short_name: 'AulaBot',
        lang: 'es',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#1b6ef3',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any' }],
      },
    }),
  ],
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    coverage: {
      // La capa de comunicación con la placa debe mantenerse cubierta; la UI se cubre con Playwright.
      include: ['src/transport/**', 'src/device/**'],
      exclude: ['src/**/*.test.ts', 'src/transport/testing/**'],
      thresholds: { statements: 85, branches: 75, functions: 90, lines: 85 },
    },
  },
}));
