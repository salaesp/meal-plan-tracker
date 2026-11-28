import { useSyncExternalStore } from 'react'
import { registerSW } from 'virtual:pwa-register'

/**
 * Actualizaciones de la app instalada.
 *
 * El service worker solo busca una versión nueva al cargar la página, y en Android la app
 * instalada puede quedar días en segundo plano sin recargarse. Por eso se vuelve a buscar cada
 * vez que la app pasa a primer plano y cada hora. Además se compara la versión de este build
 * con /version.json (que no se precachea): si difieren y el service worker no trajo nada, se
 * ofrece forzar la actualización.
 */

export type UpdateStatus =
  | 'idle'
  | 'checking'
  /** Hay un service worker nuevo instalándose; la página se recarga sola al terminar. */
  | 'updating'
  | 'current'
  /** El servidor tiene otra versión y el service worker no la trajo. */
  | 'stale'
  | 'offline'
  | 'error'

export const APP_VERSION = __APP_VERSION__
export const APP_BUILT_AT = __APP_BUILT_AT__

const CHECK_EVERY_MS = 60 * 60 * 1000
/** Evita consultar de más si la app entra y sale de primer plano seguido. */
const MIN_GAP_MS = 60 * 1000

let status: UpdateStatus = 'idle'
let registration: ServiceWorkerRegistration | undefined
let lastCheck = 0
let running: Promise<UpdateStatus> | undefined
const listeners = new Set<() => void>()

function setStatus(next: UpdateStatus) {
  status = next
  listeners.forEach((listener) => listener())
}

async function fetchServerVersion(): Promise<string | undefined> {
  const response = await fetch(`/version.json?t=${Date.now()}`, { cache: 'no-store' })
  if (!response.ok) return undefined
  const body = (await response.json()) as { version?: unknown }
  return typeof body.version === 'string' ? body.version : undefined
}

async function runCheck(): Promise<UpdateStatus> {
  if (!navigator.onLine) return 'offline'
  try {
    await registration?.update()
    if (registration?.installing || registration?.waiting) return 'updating'
    const server = await fetchServerVersion()
    // Sin version.json (por ejemplo en `pnpm dev`) no hay con qué comparar.
    if (!server || server === APP_VERSION) return 'current'
    return registration?.installing || registration?.waiting ? 'updating' : 'stale'
  } catch {
    return navigator.onLine ? 'error' : 'offline'
  }
}

/** Busca una versión nueva. Con `silent` no muestra "Buscando…" (chequeos automáticos). */
export function checkForUpdates({ silent = false } = {}): Promise<UpdateStatus> {
  if (running) return running
  lastCheck = Date.now()
  if (!silent) setStatus('checking')
  running = runCheck().then((result) => {
    running = undefined
    // Un chequeo automático sin novedades no pisa lo que se ve en Ajustes.
    if (!silent || result === 'updating' || result === 'stale') setStatus(result)
    return result
  })
  return running
}

/**
 * Último recurso: borra el service worker y su caché y recarga desde la red.
 * Los datos no se tocan: viven en localStorage y en la cuenta.
 */
export async function forceUpdate() {
  setStatus('updating')
  try {
    const registrations = await navigator.serviceWorker?.getRegistrations()
    await Promise.all((registrations ?? []).map((entry) => entry.unregister()))
    if ('caches' in window) {
      const keys = await caches.keys()
      await Promise.all(keys.map((key) => caches.delete(key)))
    }
  } finally {
    window.location.reload()
  }
}

export function startUpdates() {
  registerSW({
    immediate: true,
    onRegisteredSW(_url, registered) {
      registration = registered
      void checkForUpdates({ silent: true })
    },
  })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && Date.now() - lastCheck > MIN_GAP_MS) {
      void checkForUpdates({ silent: true })
    }
  })
  window.addEventListener('online', () => void checkForUpdates({ silent: true }))
  setInterval(() => {
    if (document.visibilityState === 'visible') void checkForUpdates({ silent: true })
  }, CHECK_EVERY_MS)
}

export function useUpdateStatus(): UpdateStatus {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => status,
  )
}
