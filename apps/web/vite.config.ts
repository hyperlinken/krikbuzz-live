import react from '@vitejs/plugin-react';
import type { Plugin } from 'vite';
import { defineConfig } from 'vite';

const API = process.env.API_URL ?? 'http://localhost:3000';

/** Tells the service worker exactly which files make up this build, so it can work offline. */
function precacheList(): Plugin {
  return {
    name: 'precache-list',
    apply: 'build',
    generateBundle(_options, bundle) {
      const worker = bundle['sw.js'];
      if (worker?.type !== 'chunk') throw new Error('The service worker was not built');
      const assets = Object.keys(bundle).filter((file) => file.startsWith('assets/'));
      const files = [
        '/',
        '/manifest.webmanifest',
        '/icon.svg',
        '/icon-192.png',
        ...assets.map((file) => `/${file}`),
      ];
      worker.code = worker.code.replace('__PRECACHE__', JSON.stringify(files));
    },
  };
}

export default defineConfig({
  plugins: [react(), precacheList()],
  build: {
    target: 'es2022',
    rollupOptions: {
      input: { app: 'index.html', sw: 'src/sw.ts' },
      output: {
        // Browsers look for the worker at one fixed address. Everything else gets a hash.
        entryFileNames: (chunk) => (chunk.name === 'sw' ? 'sw.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': API,
      '/ws': { target: API, ws: true },
    },
  },
});
