import { defineConfig } from 'vitest/config'
import preact from '@preact/preset-vite'
import { VitePWA } from 'vite-plugin-pwa'

const shop = { '/shop': { target: 'https://vapespecialisten.se', changeOrigin: true, rewrite: (p: string) => p.replace(/^\/shop/, '') } }

export default defineConfig({
  base: './',
  define: { __APP_VERSION__: JSON.stringify(process.env.npm_package_version ?? '1.0.0') },
  server: { proxy: shop },
  preview: { proxy: shop },
  build: { target: 'es2022', chunkSizeWarningLimit: 1200 },
  test: { include: ['tests/*.test.ts'] },
  plugins: [
    preact(),
    VitePWA({
      registerType: 'prompt',
      injectRegister: false,
      includeAssets: ['icons/*', 'fonts/*', 'catalog-seed.json'],
      workbox: { globPatterns: ['**/*.{js,css,html,woff2,ttf,wasm,json,png,svg}'], maximumFileSizeToCacheInBytes: 6_000_000 },
      manifest: {
        name: 'X-Vapes Inventering', short_name: 'Inventering', lang: 'sv', id: './',
        description: 'Inventeringslista för X-Vapes AB, kopplad till vapespecialisten.se',
        start_url: './', scope: './', display: 'standalone', orientation: 'any', background_color: '#141414', theme_color: '#141414',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
    }),
  ],
})
