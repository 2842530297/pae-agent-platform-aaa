import { defineConfig } from 'vite';

export default defineConfig({
  define: {
    'process.env.NODE_ENV': JSON.stringify('production'),
  },
  build: {
    lib: {
      entry: 'src/main.js',
      name: 'PaeProfilingAgent',
      fileName: () => 'agent.bundle.js',
      formats: ['iife'],
    },
    outDir: '../dist',
    emptyOutDir: true,
    sourcemap: false,
  },
});
