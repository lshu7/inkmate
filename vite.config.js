import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the same build works at a domain root, under a GitHub
  // Pages subpath, or opened from a static file server.
  base: './',
  build: {
    target: 'es2020',
    assetsInlineLimit: 0,
  },
  server: {
    host: '127.0.0.1',
    port: 5178,
  },
});
