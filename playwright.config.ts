import { defineConfig, devices } from '@playwright/test';

/**
 * The chat needs the real Supabase backend (it only stores ciphertext there), so tests run against a local
 * production build that uses the public keys from .env, or against the deployed site with E2E_BASE_URL.
 * Voice-note tests use Chromium's fake microphone.
 */
const baseURL = process.env.E2E_BASE_URL ?? 'http://localhost:4180';
const fakeMic = ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];

export default defineConfig({
  testDir: 'tests/e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: { baseURL, viewport: { width: 1280, height: 800 }, trace: 'retain-on-failure', launchOptions: { args: fakeMic } },
  projects: [
    { name: 'chromium', testIgnore: /mobile\.spec/, use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 }, launchOptions: { args: fakeMic } } },
    { name: 'mobile', testMatch: /mobile\.spec/, use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium', launchOptions: { args: fakeMic } } },
  ],
  webServer: process.env.E2E_BASE_URL
    ? undefined
    : { command: 'npx vite build --outDir .tmp/dist && npx vite preview --outDir .tmp/dist --port 4180 --strictPort', url: 'http://localhost:4180', reuseExistingServer: false, timeout: 120_000 },
});
