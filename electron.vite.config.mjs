import { resolve } from 'path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  main: {},
  preload: {},
  renderer: {
    // Relative asset URLs work on Pages, Electron file:// windows, and Capacitor.
    base: './',
    cacheDir: resolve(process.env.TEMP || '.', 'hrishikesh-browser-vite-cache'),
    resolve: {
      alias: {
        '@renderer': resolve('src/renderer/src')
      }
    },
    plugins: [react()]
  }
})
