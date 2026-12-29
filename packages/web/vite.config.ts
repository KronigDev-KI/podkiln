import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const api = process.env.PODKILN_API ?? 'http://127.0.0.1:7070';

export default defineConfig({
  plugins: [react()],
  build: { chunkSizeWarningLimit: 900 },
  server: { proxy: { '/api': api, '/e': api } },
});
