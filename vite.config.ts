import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'shared'),
    },
  },
  server: {
    port: 5175,
    proxy: {
      '/api': 'http://127.0.0.1:8045',
      '/audio': 'http://127.0.0.1:8045',
    },
  },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
});
