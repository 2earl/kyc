import { defineConfig } from 'vite';

// Builds the console app (back office now; admin and customer dashboard later) into
// public/console-app. The Worker serves it with its own CSP (src/pages.ts).
export default defineConfig({
  root: 'console',
  base: '/console-app/',
  build: { outDir: '../public/console-app', emptyOutDir: true, target: 'es2022', sourcemap: false },
});
