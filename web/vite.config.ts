import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '')
  return {
    plugins: [react()],
    server: {
      host: '0.0.0.0',
      proxy: { '/api': env.STUDIO_API_ORIGIN || 'http://127.0.0.1:8087' },
    },
  }
})
