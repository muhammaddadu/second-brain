import { defineConfig } from '@playwright/test';

// Inherited by the Electron children, including when running a single spec directly.
process.env.BRAIN_E2E_BACKGROUND = process.env.BRAIN_E2E_HEADED === '1' ? '0' : '1';

// E2E drives the built Electron app directly (see e2e/app.spec.ts) — no dev server, so no
// webServer here. `pnpm test:e2e` runs `electron-vite build` first to produce out/.
export default defineConfig({
  testDir: './e2e',
  timeout: 30_000,
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
});
