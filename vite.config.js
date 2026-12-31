import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    open: '/index.dev.html',
  },
  build: {
    rollupOptions: {
      input: 'index.dev.html',
    },
  },
})
