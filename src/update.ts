import { registerSW } from 'virtual:pwa-register'

/**
 * Actualizaciones de la app instalada, sin intervención del usuario.
 *
 * El service worker solo busca una versión nueva al cargar la página, y en Android la app
 * instalada puede quedar días en segundo plano sin recargarse. Por eso se vuelve a buscar al
 * volver a primer plano, al recuperar conexión y cada hora.
 *
 * Una versión nueva se aplica (recargando) solo en un momento que no interrumpa: con la app en
 * segundo plano, o al abrirla/volver a ella antes de que el usuario toque algo. Si ya está
 * usándola, se espera a la próxima vez que la deje.
 *
 * Como respaldo se compara la versión de este build con /version.json (que no se precachea):
 * si difieren y el service worker no trajo nada, se borra la caché y se recarga, una sola vez
 * por versión para no entrar en un bucle.
 */

export const APP_VERSION = __APP_VERSION__
export const APP_BUILT_AT = __APP_BUILT_AT__

const CHECK_EVERY_MS = 60 * 60 * 1000
/** Evita consultar de más si la app entra y sale de primer plano seguido. */
const MIN_GAP_MS = 60 * 1000
const FORCED_KEY = 'app-update-forced'

type Pending = 'none' | 'worker' | 'reset'

let registration: ServiceWorkerRegistration | undefined
let applyWorker: (() => Promise<void>) | undefined
let pending: Pending = 'none'
/** Si el usuario tocó algo desde que la app pasó a primer plano. */
let interacted = false
let lastCheck = 0
let checking = false

function readForced(): string | null {
  try {
    return localStorage.getItem(FORCED_KEY)
  } catch {
    return null
  }
}

function writeForced(version: string) {
  try {
    localStorage.setItem(FORCED_KEY, version)
  } catch {
    // Sin almacenamiento igual se intenta; a lo sumo se repite en otra sesión.
  }
}

async function resetAndReload() {
  try {
    const registrations = (await navigator.serviceWorker?.getRegistrations()) ?? []
    await Promise.all(registrations.map((entry) => entry.unregister()))
    if ('caches' in window) {
      const keys = await caches.keys()
      await Promise.all(keys.map((key) => caches.delete(key)))
    }
  } finally {
    window.location.reload()
  }
}

/** Aplica lo pendiente si no interrumpe al usuario. */
function applyIfSafe() {
  if (pending === 'none') return
  if (document.visibilityState === 'visible' && interacted) return
  const action = pending
  pending = 'none'
  // Con `prompt`, el plugin recarga la página cuando el service worker nuevo toma el control.
  if (action === 'worker') void applyWorker?.()
  else void resetAndReload()
}

function queue(action: Exclude<Pending, 'none'>) {
  if (pending !== 'worker') pending = action
  applyIfSafe()
}

async function fetchServerVersion(): Promise<string | undefined> {
  const response = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
  if (!response.ok) return undefined
  const body = (await response.json()) as { version?: unknown }
  return typeof body.version === 'string' ? body.version : undefined
}

async function check() {
  if (checking || !navigator.onLine) return
  checking = true
  lastCheck = Date.now()
  try {
    await registration?.update()
    if (registration?.installing || registration?.waiting || pending === 'worker') return
    const server = await fetchServerVersion()
    // Sin version.json (por ejemplo en `pnpm dev`) no hay con qué comparar.
    if (!server || server === APP_VERSION || readForced() === server) return
    writeForced(server)
    queue('reset')
  } catch {
    // Sin red o con error del servidor: se reintenta en el próximo chequeo.
  } finally {
    checking = false
  }
}

export function startUpdates() {
  applyWorker = registerSW({
    immediate: true,
    onNeedRefresh: () => queue('worker'),
    onRegisteredSW(_url, registered) {
      registration = registered
      void check()
    },
  })

  const markInteraction = () => {
    interacted = true
  }
  window.addEventListener('pointerdown', markInteraction, { capture: true, passive: true })
  window.addEventListener('keydown', markInteraction, { capture: true })

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      applyIfSafe()
      return
    }
    interacted = false
    applyIfSafe()
    if (Date.now() - lastCheck > MIN_GAP_MS) void check()
  })
  window.addEventListener('online', () => void check())
  setInterval(() => {
    if (document.visibilityState === 'visible') void check()
  }, CHECK_EVERY_MS)
}
