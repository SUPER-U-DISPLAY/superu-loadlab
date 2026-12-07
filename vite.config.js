import { defineConfig } from 'vite';
export default defineConfig({
  // Relative assets work both under a repository Pages path and a custom domain.
  base: './',
  server: { host: '0.0.0.0', allowedHosts: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 1300 },
});
