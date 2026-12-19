import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8788',
        changeOrigin: true,
      },
    },
  },
  // @ts-expect-error vitest configuration in vite config
  test: {
    testTimeout: 10000,
    exclude: ['**/node_modules/**', '**/dist/**', 'e2e/**'],
  },
})

