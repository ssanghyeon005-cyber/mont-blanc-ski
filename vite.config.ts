import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the build also works from a sub-path (GitHub Pages, itch.io...).
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
