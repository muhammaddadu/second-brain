import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'electron-vite';

// The build environment (development | beta | production), baked into every process so the app
// knows its own flavour — e.g. the renderer shows an env badge for non-production builds. Matches
// the packaging env in build/environments.cjs; defaults to development for `pnpm dev`.
const APP_ENV = JSON.stringify(process.env.BUILD_ENV || 'development');
const define = { __APP_ENV__: APP_ENV };

// Uses electron-vite's conventional layout: main → src/main/index.ts,
// preload → src/preload/index.ts, renderer → src/renderer/index.html.
export default defineConfig({
  main: {
    define,
    build: {
      // Bundle our workspace code. Keep native/WASM libraries and BlockNote's jsdom
      // subpath external so their runtime assets resolve in both dev and packaged builds.
      externalizeDeps: { exclude: ['@brain/core', 'chokidar'] },
    },
  },
  preload: { define },
  renderer: {
    define,
    plugins: [react(), tailwindcss()],
  },
});
