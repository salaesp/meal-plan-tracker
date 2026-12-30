/**
 * Actualizaciones de la app instalada, sin intervención del usuario.
 *
 * El service worker solo busca una versión nueva al cargar la página, y la app instalada puede
 * quedar días en segundo plano sin recargarse. Por eso se vuelve a buscar al volver a primer
 * plano, al recuperar conexión y cada hora.
 *
 * Una versión nueva se aplica (recargando) solo en un momento que no interrumpa: con la app en
 * segundo plano, o al abrirla/volver a ella antes de que el usuario toque algo. Si ya está
 * usándola, se espera a la próxima vez que la deje.
 *
 * iOS congela la app apenas pasa a segundo plano, así que cualquier paso puede quedar por la
 * mitad. Por eso el service worker nuevo se activa solo al instalarse (src/sw.ts), sin esperar un
 * mensaje de la página: aunque iOS la congele o la cierre, al abrirla de nuevo ya carga la
 * versión nueva. Acá solo falta recargar la página abierta, y toda espera tiene un límite.
 *
 * Como respaldo se compara la versión de este build con /version.json (que no se precachea):
 * si difieren y no hay un service worker nuevo en camino, se recarga; si no alcanza, se borra
 * la caché y se recarga. Cada paso una sola vez por versión, para no entrar en un bucle.
 */

export const APP_VERSION = __APP_VERSION__
export const APP_BUILT_AT = __APP_BUILT_AT__

const CHECK_EVERY_MS = 60 * 60 * 1000
/** Evita consultar de más si la app entra y sale de primer plano seguido. */
const MIN_GAP_MS = 60 * 1000
const TIMEOUT_MS = 15 * 1000
const FORCED_KEY = 'app-update-forced'

let registration: ServiceWorkerRegistration | undefined
/** Ya hay un service worker nuevo activo: basta con recargar. */
let updateReady = false
/** Versión del servidor que este build no tiene y que el service worker no trajo. */
let staleAgainst: string | undefined
/** Si el usuario tocó algo desde que la app pasó a primer plano. */
let interacted = false
let lastCheck = 0
let checking = false
let reloading = false

/** Pasos del respaldo ya intentados para esa versión: 0 ninguno, 1 recargar, 2 borrar la caché. */
function forcedSteps(version: string): number {
  try {
    const [saved, steps] = (localStorage.getItem(FORCED_KEY) ?? '').split('|')
    return saved === version ? Number(steps ?? 2) : 0
  } catch {
    // Sin almacenamiento no se puede evitar un bucle: mejor no forzar.
    return 2
  }
}

function writeForced(version: string, steps: number): boolean {
  try {
    localStorage.setItem(FORCED_KEY, `${version}|${steps}`)
    return true
  } catch {
    return false
  }
}

function withTimeout<T>(promise: Promise<T>): Promise<T | undefined> {
  return Promise.race([promise, new Promise<undefined>((resolve) => setTimeout(resolve, TIMEOUT_MS))])
}

function reload() {
  if (reloading) return
  reloading = true
  // Si iOS congela la app justo acá y la recarga no ocurre, que se pueda volver a intentar.
  setTimeout(() => (reloading = false), TIMEOUT_MS)
  window.location.reload()
}

async function clearCaches() {
  const registrations = (await navigator.serviceWorker?.getRegistrations()) ?? []
  await Promise.all(registrations.map((entry) => entry.unregister()))
  if ('caches' in window) {
    const keys = await caches.keys()
    await Promise.all(keys.map((key) => caches.delete(key)))
  }
}

function force(version: string) {
  staleAgainst = undefined
  const steps = forcedSteps(version)
  if (steps >= 2 || !writeForced(version, steps + 1)) return
  if (steps === 0) reload()
  else void withTimeout(clearCaches()).catch(() => undefined).then(reload)
}

/** Aplica lo que haya pendiente si no interrumpe al usuario. Se puede llamar las veces que haga falta. */
function applyIfSafe() {
  if (document.visibilityState === 'visible' && interacted) return
  if (updateReady) reload()
  else if (staleAgainst) force(staleAgainst)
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
    // Si falla la búsqueda del service worker, igual se compara la versión.
    if (registration) await withTimeout(registration.update()).catch(() => undefined)
    // Si se está instalando, avisa `controllerchange` al terminar.
    if (!updateReady && !registration?.installing) {
      const server = await withTimeout(fetchServerVersion())
      // Sin version.json (por ejemplo en `pnpm dev`) no hay con qué comparar.
      staleAgainst = server && server !== APP_VERSION ? server : undefined
    }
    applyIfSafe()
  } catch {
    // Sin red o con error del servidor: se reintenta en el próximo chequeo.
  } finally {
    checking = false
  }
}

async function register() {
  if (!('serviceWorker' in navigator)) return
  let controlled = Boolean(navigator.serviceWorker.controller)
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    // La primera vez que se instala toma el control de esta misma versión: no hace falta recargar.
    if (controlled) updateReady = true
    controlled = true
    applyIfSafe()
  })
  try {
    registration = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' })
  } catch {
    // Sin service worker igual se compara la versión.
  }
}

export function startUpdates() {
  if (!import.meta.env.PROD) return
  void register().then(check)

  const markInteraction = () => {
    interacted = true
  }
  window.addEventListener('pointerdown', markInteraction, { capture: true, passive: true })
  window.addEventListener('keydown', markInteraction, { capture: true })

  const resume = () => {
    interacted = false
    applyIfSafe()
    if (Date.now() - lastCheck > MIN_GAP_MS) void check()
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') applyIfSafe()
    else resume()
  })
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) resume()
  })
  window.addEventListener('online', () => void check())
  setInterval(() => {
    if (document.visibilityState === 'visible') void check()
  }, CHECK_EVERY_MS)
}
