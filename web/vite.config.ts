import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { communityDevProxy } from './scripts/community-dev-routing.ts'

export default defineConfig({
  plugins: [react()],
  base: '/',
  server: {
    proxy: process.env.LWCC_EDGE_DEV === '1' ? communityDevProxy() : { '/api': 'http://127.0.0.1:3001' },
  },
  build: {
    target: 'es2023',
    assetsInlineLimit: 0,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: 'vendor-react',
              test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/,
              priority: 20,
            },
            {
              name: 'vendor-geo',
              test: /node_modules[\\/](d3-geo|d3-array|topojson-client|world-atlas|lucide-react)[\\/]/,
              priority: 10,
            },
          ],
        },
      },
    },
  },
})
