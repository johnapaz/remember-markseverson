import { defineConfig } from '@playwright/test';

const phone = { hasTouch: true, isMobile: true, deviceScaleFactor: 2 };

export default defineConfig({
  testDir: 'e2e',
  timeout: 45_000,
  workers: 2,
  reporter: [['list']],
  use: { baseURL: 'http://localhost:4173' },
  webServer: [
    { command: 'npx vite preview --outDir dist-local --port 4173 --strictPort', port: 4173, reuseExistingServer: true },
    { command: 'npx vite preview --outDir dist --port 4174 --strictPort --bypass-lock', port: 4174, reuseExistingServer: true },
  ],
  projects: [
    { name: 'android-narrow', testMatch: /pages/, use: { ...phone, viewport: { width: 320, height: 640 } } },
    { name: 'fold-cover', testMatch: /pages/, use: { ...phone, viewport: { width: 360, height: 880 } } },
    { name: 'fold-open', testMatch: /pages/, use: { ...phone, viewport: { width: 690, height: 830 } } },
    { name: 'iphone', testMatch: /pages/, use: { ...phone, viewport: { width: 390, height: 844 } } },
    { name: 'iphone-webkit', testMatch: /pages|flows|network/, use: { ...phone, browserName: 'webkit', viewport: { width: 390, height: 844 } } },
    { name: 'tablet', testMatch: /pages/, use: { ...phone, viewport: { width: 820, height: 1180 } } },
    { name: 'desktop', testMatch: /pages/, use: { viewport: { width: 1440, height: 900 } } },
    { name: 'tv', testMatch: /pages/, use: { viewport: { width: 1920, height: 1080 } } },
    { name: 'backend', testMatch: /backend/, timeout: 240_000, use: { viewport: { width: 1280, height: 800 } } },
    { name: 'flows', testMatch: /flows|network/, use: { ...phone, viewport: { width: 390, height: 844 } } },
  ],
});
