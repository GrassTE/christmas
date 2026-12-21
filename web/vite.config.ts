import { mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

const webRoot = fileURLToPath(new URL('.', import.meta.url));
const outDir = fileURLToPath(new URL('../dist/web', import.meta.url));

// Vite 7's esbuild step writes a short-lived scratch file into the OS temp
// directory. On locked-down Windows shells that directory can be read-only for
// child processes, so point the build's temp directory at a local scratch
// folder and remove it once the bundle is written.
if (process.platform === 'win32') {
  const localTemp = fileURLToPath(new URL('./.tmp', import.meta.url));
  try {
    mkdirSync(localTemp, { recursive: true });
    process.env.TMP = localTemp;
    process.env.TEMP = localTemp;
  } catch {
    // If the local scratch directory cannot be created, keep the default temp.
  }
}

const cleanScratch = (): Plugin => ({
  name: 'gift-exchange-clean-scratch',
  apply: 'build',
  closeBundle() {
    if (process.platform !== 'win32') return;
    try {
      rmSync(fileURLToPath(new URL('./.tmp', import.meta.url)), {
        recursive: true,
        force: true,
      });
    } catch {
      // A leftover scratch folder is harmless; never fail a good build over it.
    }
  },
});

// The Vite config lives in web/ while the npm scripts run from the repo root.
// `root` pins the HTML entry to web/index.html and `outDir` emits to dist/web,
// where the Express server serves the SPA from.
export default defineConfig({
  root: webRoot,
  plugins: [react(), cleanScratch()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:3000',
        changeOrigin: false,
      },
    },
  },
  preview: {
    port: 4173,
  },
  build: {
    outDir,
    emptyOutDir: true,
    target: 'es2022',
    sourcemap: false,
  },
});
