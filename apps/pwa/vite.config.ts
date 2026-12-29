import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      manifest: {
        name: 'Friday Chat',
        short_name: 'Friday',
        theme_color: '#f7f5ef',
        background_color: '#fdfcf8',
        display: 'standalone',
        icons: [192, 512].map((size) => ({
          src: '/icon-' + size + '.png',
          sizes: size + 'x' + size,
          type: 'image/png',
        })),
      },
      workbox: {
        globPatterns: ['**/*.{js,css,html,woff2,png,svg,webmanifest}'],
        navigateFallbackDenylist: [/^\/(?:agent|relay)\b/],
      },
    }),
  ],
  server: {
    proxy: {
      '/relay': { target: 'ws://localhost:7447', ws: true },
      '/agent': { target: 'http://127.0.0.1:8788', rewrite: (p) => p.slice(6) },
    },
  },
})
