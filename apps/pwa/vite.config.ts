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
        // The server marks the shell with its launch mode. Never pin that choice
        // to a build hash or cache API responses, even across restarts on one port.
        globPatterns: ['**/*.{js,css,woff2,png,svg,webmanifest}'],
        navigateFallback: null,
        runtimeCaching: [
          {
            urlPattern: ({ request, url, sameOrigin }) =>
              sameOrigin &&
              request.mode === 'navigate' &&
              (url.pathname === '/' || url.pathname === '/index.html') &&
              !url.search,
            handler: 'NetworkFirst',
            options: { cacheName: 'friday-navigation', cacheableResponse: { statuses: [200] } },
          },
        ],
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
