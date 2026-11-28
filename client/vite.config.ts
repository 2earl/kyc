import { cpSync, existsSync } from 'node:fs';
import { defineConfig } from 'vite';

// Builds the capture app into public/capture. The MediaPipe wasm and the model files
// (scripts/fetch-models.mjs, pinned in client/models.json) are copied next to it, so the page
// loads nothing from a third-party origin except Turnstile (the CSP is built on that).
export default defineConfig({
  root: 'client',
  base: '/capture/',
  build: { outDir: '../public/capture', emptyOutDir: true, target: 'es2022', sourcemap: false },
  plugins: [
    {
      name: 'copy-mediapipe-assets',
      closeBundle() {
        cpSync('node_modules/@mediapipe/tasks-vision/wasm', 'public/capture/wasm', {
          recursive: true,
        });
        if (existsSync('.cache/models'))
          cpSync('.cache/models', 'public/capture/models', { recursive: true });
      },
    },
  ],
});
