import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  base: '/kv-app/',
  plugins: [react()],
  resolve: {
    alias: {
      '@imv': path.resolve(root, '../../vendor/infer-memory-visualizer/app'),
      'kv-cache-calculator/models': path.resolve(root, '../../vendor/kv-cache-calculator/models.js'),
      'kv-cache-calculator': path.resolve(root, '../../vendor/kv-cache-calculator/calculator-core.js'),
    },
  },
  build: {
    outDir: path.resolve(root, '../static/kv-app'),
    emptyOutDir: true,
    sourcemap: false,
  },
});
