import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import { fileURLToPath } from 'node:url'
export default defineConfig({
  plugins: [vue()], base: '/wiki/',
  build: { outDir: '../wiki-server/public', emptyOutDir: true,
    rollupOptions: { input: fileURLToPath(new URL('./wiki.html', import.meta.url)) } },
})
