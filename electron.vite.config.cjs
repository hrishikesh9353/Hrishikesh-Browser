const { resolve } = require('node:path')

module.exports = async () => {
  const { defineConfig } = await import('electron-vite')
  const { default: react } = await import('@vitejs/plugin-react')

  return defineConfig({
    main: {},
    preload: {},
    renderer: {
      cacheDir: resolve(process.env.TEMP || '.', 'hrishikesh-browser-vite-cache'),
      resolve: {
        alias: {
          '@renderer': resolve('src/renderer/src')
        }
      },
      plugins: [react()]
    }
  })
}
