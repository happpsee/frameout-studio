import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    strictPort: true,
    proxy: { '/api': { target: 'http://127.0.0.1:8000', changeOrigin: false } },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['src/test-setup.ts'],
    restoreMocks: true,
    clearMocks: true,
    // The whole-app tests take under a second here but 5–7 s on a busy CI runner, where lint,
    // type checks and every package's tests run at once. A test that runs past its time limit
    // keeps running into the next ones and fails them too, so the limit leaves room.
    testTimeout: 20_000,
  },
});
