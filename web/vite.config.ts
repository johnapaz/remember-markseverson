import { defineConfig } from 'vite';

export default defineConfig(({ mode }) => ({
  // The hash-routed preview is hosted under an unknown folder, so its paths are relative.
  base: mode === 'preview-page' ? './' : '/',
  build: { target: 'es2022', assetsInlineLimit: 0 },
  server: { proxy: { '/api': process.env.API_ORIGIN ?? 'http://localhost:8787' } },
}));
