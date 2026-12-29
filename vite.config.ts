import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the build also works from a sub-path (GitHub Pages, itch.io...).
  base: './',
  worker: { format: 'es' },
  // It finds its .wasm next to itself, which bundling for the dev server would break.
  optimizeDeps: { exclude: ['physx-js-webidl'] },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
