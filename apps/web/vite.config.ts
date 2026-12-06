import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: {
      '/api/v1/auth': 'http://localhost:4001',
      '/api/v1/applications': 'http://localhost:4001',
      '/api/v1/candidates': 'http://localhost:4001',
      '/api/v1/payments': 'http://localhost:4001',
      '/api/v1/examination': 'http://localhost:4002',
      '/api/v1/evaluation': 'http://localhost:4003',
      '/api/v1/results': 'http://localhost:4004',
      '/api/v1/notifications': 'http://localhost:4005',
      '/simulators': 'http://localhost:4010',
    },
  },
});
