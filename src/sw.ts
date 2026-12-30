/**
 * Service worker: deja la app disponible sin conexión (lo que antes generaba
 * Workbox solo) y muestra los recordatorios que manda el Worker.
 */
import { clientsClaim } from 'workbox-core'
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching'
import { NavigationRoute, registerRoute } from 'workbox-routing'

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<string | { url: string; revision: string | null }> }

// La versión nueva se activa sola apenas se instala; la página elige cuándo recargar
// (src/update.ts). Esperar a que la página lo pida no es confiable: iOS la congela al salir, y si
// el pedido coincide con otro de la app el service worker puede quedar en espera para siempre.
self.addEventListener('install', () => void self.skipWaiting())
clientsClaim()

precacheAndRoute(self.__WB_MANIFEST)
cleanupOutdatedCaches()
// /api/* siempre va a la red (Worker e ingreso con Google).
registerRoute(new NavigationRoute(createHandlerBoundToURL('index.html'), { denylist: [/^\/api\//] }))

interface Reminder {
  key: string
  date: string
  title: string
  body: string
  url: string
  mealId?: string
  actions?: { action: string; title: string }[]
}

/** Lo que guarda cada notificación para cuando la tocan. */
interface ReminderData {
  date: string
  url: string
  mealId?: string
}

// Una sola notificación a la vez: la nueva reemplaza a la anterior.
const TAG = 'recordatorio'

self.addEventListener('push', (event) => {
  let reminder: Reminder | null = null
  try {
    reminder = event.data?.json() as Reminder
  } catch {
    reminder = null
  }
  if (!reminder?.title) return
  const data: ReminderData = { date: reminder.date, url: reminder.url, mealId: reminder.mealId }
  event.waitUntil(
    self.registration.showNotification(reminder.title, {
      body: reminder.body,
      tag: TAG,
      // Sin esto, si quedaba otro aviso sin ver, el nuevo lo reemplaza en silencio.
      renotify: true,
      icon: '/pwa-192x192.png',
      // Monocromo y transparente: Android dibuja solo su silueta en la barra.
      badge: '/badge-96x96.png',
      lang: 'es-AR',
      data,
      // `actions` todavía no está en los tipos de TypeScript.
      ...(reminder.actions ? { actions: reminder.actions } : {}),
    } as NotificationOptions),
  )
})

async function openApp(url: string): Promise<void> {
  const target = new URL(`/${url}`, self.location.origin).href
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  const open = windows[0] as WindowClient | undefined
  if (open) {
    await open.navigate(target).catch(() => null)
    await open.focus()
  } else {
    await self.clients.openWindow(target)
  }
}

self.addEventListener('notificationclick', (event) => {
  const notification = event.notification
  const data = notification.data as ReminderData | undefined
  notification.close()
  if (!data) return
  event.waitUntil(
    (async () => {
      if (event.action && data.mealId) {
        const response = await fetch('/api/push/mark', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ date: data.date, mealId: data.mealId, status: event.action }),
        }).catch(() => null)
        if (response?.ok) {
          // Si la app está abierta, que traiga el cambio ya.
          for (const client of await self.clients.matchAll({ type: 'window' })) client.postMessage({ type: 'data-changed' })
          return
        }
        // Sin conexión o sin sesión: se abre la app en esa comida para marcarla ahí.
      }
      await openApp(data.url)
    })(),
  )
})

// El navegador cambió o venció la suscripción: se vuelve a suscribir y el servidor
// pasa el modo y el horario de la anterior a la nueva.
self.addEventListener('pushsubscriptionchange', (event) => {
  const change = event as ExtendableEvent & { oldSubscription?: PushSubscription | null; newSubscription?: PushSubscription | null }
  event.waitUntil(
    (async () => {
      const old = change.oldSubscription ?? null
      const key = old?.options.applicationServerKey
      let subscription = change.newSubscription ?? (await self.registration.pushManager.getSubscription())
      if (!subscription && key) {
        subscription = await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })
      }
      if (!subscription) return
      await fetch('/api/push/subscription', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ subscription: subscription.toJSON(), oldEndpoint: old?.endpoint }),
      }).catch(() => null)
    })().catch(() => null),
  )
})
