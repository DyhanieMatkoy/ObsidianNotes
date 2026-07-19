import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  base: './',
  server: { host: true, port: 5173 },
  preview: {
    host: true,
    port: 4173,
    headers: {
      // Make sure browsers always fetch the fresh bundle, not a cached one.
      'Cache-Control': 'no-cache, no-store, must-revalidate',
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: false,
    // Don't emit crossorigin="" on script/link tags — breaks file:// and some browsers.
    modulePreload: { polyfill: false },
  },
})
