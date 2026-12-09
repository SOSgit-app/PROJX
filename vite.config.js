import { defineConfig } from 'vite'

// Set VITE_BASE=/your-repo/ for GitHub Pages project sites
// Cloud Run builds use VITE_BASE=/ and VITE_USE_API=1
export default defineConfig({
  base: process.env.VITE_BASE || '/PROJX/',
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8080',
        changeOrigin: true,
      },
    },
  },
})
