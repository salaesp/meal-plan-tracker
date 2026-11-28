import react from '@vitejs/plugin-react'
import { VitePWA } from 'vite-plugin-pwa'
import { execSync } from 'node:child_process'
import { defineConfig, type Plugin } from 'vite'

/** Identifica cada build: commit corto + fecha. La app lo compara con /version.json. */
function buildVersion(): { version: string; builtAt: string } {
  const builtAt = new Date().toISOString()
  let commit = process.env.WORKERS_CI_COMMIT_SHA ?? ''
  if (!commit) {
    try {
      commit = execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim()
    } catch {
      commit = 'local'
    }
  }
  return { version: `${commit.slice(0, 7)}-${builtAt.replace(/\D/g, '').slice(0, 14)}`, builtAt }
}

const build = buildVersion()

/** Publica /version.json. No se precachea: siempre refleja lo que está sirviendo el servidor. */
const versionFile: Plugin = {
  name: 'version-file',
  apply: 'build',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'version.json', source: JSON.stringify(build) })
  },
}

export default defineConfig({
  define: {
    __APP_VERSION__: JSON.stringify(build.version),
    __APP_BUILT_AT__: JSON.stringify(build.builtAt),
  },
  server: {
    // `pnpm dev:api` levanta el Worker en 8788. Se conserva el Host
    // para que el ingreso funcione en el origen del front.
    proxy: { '/api': { target: 'http://127.0.0.1:8788', changeOrigin: false } },
  },
  plugins: [
    react(),
    versionFile,
    VitePWA({
      // La app decide cuándo aplicar una versión nueva para no recargar en pleno uso (src/update.ts).
      registerType: 'prompt',
      includeAssets: ['icon.svg', 'apple-touch-icon.png'],
      manifest: {
        name: 'Mi plan de comidas',
        short_name: 'Mi plan',
        description: 'Seguimiento diario del plan nutricional',
        lang: 'es-AR',
        display: 'standalone',
        theme_color: '#f6f1e9',
        background_color: '#f6f1e9',
        icons: [
          { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Incluye las fuentes para que funcionen offline.
        globPatterns: ['**/*.{js,css,html,woff2,svg,png}'],
        // El lector de PDF pesa 1,6 MB y la carga con IA ya requiere conexión.
        globIgnores: ['**/pdfjs-*.js'],
        // /api/* siempre va a la red (Worker e ingreso con Google).
        navigateFallbackDenylist: [/^\/api\//],
        // Controla la página desde la primera visita (offline sin tener que reabrir).
        clientsClaim: true,
      },
    }),
  ],
})
