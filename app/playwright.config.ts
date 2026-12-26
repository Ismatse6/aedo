import { defineConfig, devices } from '@playwright/test';

const chrome = process.env.PW_CHANNEL ?? (process.env.CI ? undefined : 'chrome');
const chromium = { channel: chrome, launchOptions: { args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] } };

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  timeout: 30000,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:5274/',
    locale: 'es-ES',
    // The app starts in English; these tests speak Spanish and leave the real catalogue alone.
    storageState: { cookies: [], origins: [{ origin: 'http://127.0.0.1:5274', localStorage: [{ name: 'aedo.settings', value: '{"uiLang":"es","catalog":false}' }] }] },
    actionTimeout: 8000,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'escritorio', use: { ...chromium, viewport: { width: 1280, height: 800 } } },
    { name: 'movil', use: { ...devices['Pixel 7'], ...chromium } },
    // Safari and Firefox need a sound card, even a silent one, and their own downloads: PW_ALL=1.
    ...(process.env.PW_ALL
      ? [
          // With a service worker, Playwright does not see the requests of WebKit.
          { name: 'iphone', use: { ...devices['iPhone 15'], serviceWorkers: 'block' as const } },
          { name: 'firefox', use: { ...devices['Desktop Firefox'] } },
        ]
      : []),
  ],
  webServer: { command: 'npx vite preview --host 127.0.0.1 --strictPort', url: 'http://127.0.0.1:5274/', reuseExistingServer: !process.env.CI },
});
