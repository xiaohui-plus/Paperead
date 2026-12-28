import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { pdfjsSupportAssets } from './vite.pdfjs-support'

export default defineConfig({
  plugins: [react(), pdfjsSupportAssets()],
  server: {
    port: 5173,
    host: true,
    // 本地服务（python -m server.main，默认 8010）代理过去，避免 CORS
    proxy: { '/api': { target: 'http://127.0.0.1:8010', changeOrigin: false } },
  },
  preview: { port: 4173 },
})
