import { cpSync } from 'node:fs';
import { defineConfig } from 'vite';

// Builds the capture app into public/capture. The MediaPipe wasm is copied next to it so the page
// loads nothing from a third-party CDN except Turnstile (CSP is built on that).
export default defineConfig({
  root: 'client',
  base: '/capture/',
  build: { outDir: '../public/capture', emptyOutDir: true, target: 'es2022', sourcemap: false },
  plugins: [
    {
      name: 'copy-mediapipe-wasm',
      closeBundle() {
        cpSync('node_modules/@mediapipe/tasks-vision/wasm', 'public/capture/wasm', {
          recursive: true,
        });
      },
    },
  ],
});
