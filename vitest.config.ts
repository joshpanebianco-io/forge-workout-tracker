import { defineConfig } from 'vitest/config'
import react from '@vitejs/plugin-react'
import path from 'path'

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
      'virtual:pwa-register/react': path.resolve(__dirname, './src/test/pwa-register-stub.ts'),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test/setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    // Overrides .env.local so a test run can never address the real project.
    env: {
      VITE_SUPABASE_URL: 'http://fake.test',
      VITE_SUPABASE_ANON_KEY: 'test-key',
    },
  },
})
