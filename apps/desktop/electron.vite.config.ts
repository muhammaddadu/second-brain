import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, rmSync } from 'node:fs';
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
    plugins: [
      {
        name: 'on-device-summary',
        buildStart() {
          if (process.platform !== 'darwin') return;
          const binary = 'out/native/brain-summary';
          mkdirSync('out/native', { recursive: true });
          rmSync(binary, { force: true });
          let sdk: string;
          try {
            sdk = execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-version'], {
              encoding: 'utf8',
            });
          } catch {
            return;
          }
          cpSync('../../assets/brand/courier-small.svg', 'out/native/courier-small.svg');
          for (const tool of ['Power', 'Menu']) {
            const output = `out/native/brain-${tool.toLowerCase()}`;
            const targets = ['arm64', 'x86_64'].map((arch) => {
              const target = `${output}-${arch}`;
              execFileSync('xcrun', [
                'swiftc',
                '-target',
                `${arch}-apple-macos11.0`,
                `native/${tool}.swift`,
                '-o',
                target,
              ]);
              return target;
            });
            execFileSync('xcrun', ['lipo', '-create', ...targets, '-output', output]);
            for (const target of targets) rmSync(target);
          }
          if (Number.parseInt(sdk, 10) < 26) return;
          execFileSync(
            'xcrun',
            [
              '--sdk',
              'macosx',
              'swiftc',
              '-target',
              'arm64-apple-macos26.0',
              'native/Summary.swift',
              '-o',
              binary,
            ],
            { stdio: 'inherit' },
          );
        },
      },
    ],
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
    optimizeDeps: { exclude: ['@excalidraw/excalidraw'] },
    plugins: [
      react(),
      tailwindcss(),
      {
        name: 'local-drawing-fonts',
        // SDK 0.18 appends the CDN even with EXCALIDRAW_ASSET_PATH configured.
        transform(code, id) {
          if (!id.includes('@excalidraw/excalidraw/') || !code.includes('.ASSETS_FALLBACK_URL'))
            return;
          return code.replace(
            /(\w+)\.push\(new URL\(\w+,\s*\w+\.ASSETS_FALLBACK_URL\)\)/g,
            '$1.length',
          );
        },
        writeBundle() {
          cpSync('node_modules/@excalidraw/excalidraw/dist/prod/fonts', 'out/renderer/fonts', {
            recursive: true,
          });
        },
        configureServer(server) {
          server.middlewares.use((req, _res, next) => {
            if (req.url?.startsWith('/fonts/'))
              req.url =
                '/@fs/' +
                process.cwd() +
                '/node_modules/@excalidraw/excalidraw/dist/prod' +
                req.url;
            next();
          });
        },
      },
    ],
  },
});
