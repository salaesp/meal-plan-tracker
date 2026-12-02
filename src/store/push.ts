/**
 * Recordatorios en este dispositivo: permiso, suscripción a Web Push y
 * preferencias. El servidor guarda la suscripción; acá se recuerdan el modo y
 * el horario aunque la suscripción se pierda o se apaguen los avisos, para
 * poder restaurarla igual y no volver a los valores por defecto.
 */
import { DEFAULT_DAY_END, REMINDER_MODES, type ReminderPrefs } from '../domain/reminders'

const PREFS_KEY = 'meal-plan:reminders'

export type PushSupport = 'ok' | 'unsupported' | 'install' | 'denied'

/** Si este navegador puede recibir recordatorios, o qué falta. */
export function pushSupport(): PushSupport {
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    // En iPhone solo funciona con la app agregada a la pantalla de inicio.
    const ios = /iPad|iPhone|iPod/.test(navigator.userAgent)
    return ios && !window.matchMedia('(display-mode: standalone)').matches ? 'install' : 'unsupported'
  }
  return Notification.permission === 'denied' ? 'denied' : 'ok'
}

interface StoredPrefs extends ReminderPrefs {
  /** `false`: el usuario los apagó. Sin el campo (versiones viejas), están activos. */
  enabled?: boolean
}

function readStored(): StoredPrefs | null {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<StoredPrefs> | null
    if (!parsed || !REMINDER_MODES.includes(parsed.mode!)) return null
    return {
      mode: parsed.mode!,
      dayEnd: typeof parsed.dayEnd === 'string' ? parsed.dayEnd : DEFAULT_DAY_END,
      enabled: parsed.enabled !== false,
    }
  } catch {
    return null
  }
}

/** Último modo y horario elegidos en este dispositivo, estén o no activos. */
export function readPrefs(): ReminderPrefs | null {
  const stored = readStored()
  return stored && { mode: stored.mode, dayEnd: stored.dayEnd }
}

function writePrefs(prefs: ReminderPrefs, enabled: boolean) {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, enabled }))
  } catch {
    // Sin almacenamiento solo se pierde lo que muestra Ajustes.
  }
}

function keyBytes(base64url: string): Uint8Array<ArrayBuffer> {
  const base64 = base64url.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(base64url.length / 4) * 4, '=')
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

/** Código y motivo de un error de la API, para poder diagnosticarlo. */
async function serverError(response: Response): Promise<string> {
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null
  return typeof body?.error === 'string' ? `${response.status}: ${body.error}` : `error ${response.status}`
}

/** Activa o actualiza los recordatorios. Devuelve un mensaje de error, o `null`. */
export async function enableReminders(prefs: ReminderPrefs): Promise<string | null> {
  const permission = await Notification.requestPermission()
  if (permission !== 'granted') return 'Sin permiso para notificaciones. Se puede dar desde los ajustes del navegador.'

  const keyResponse = await fetch('/api/push/key').catch(() => null)
  if (!keyResponse?.ok) {
    return keyResponse?.status === 503 ? 'Los recordatorios todavía no están configurados en el servidor.' : 'No hay conexión.'
  }
  const { publicKey } = (await keyResponse.json()) as { publicKey: string }

  const registration = await navigator.serviceWorker.ready
  let subscription = await registration.pushManager.getSubscription()
  // Si cambió la clave del servidor, la suscripción vieja ya no sirve.
  const current = subscription?.options.applicationServerKey
  if (subscription && current && new Uint8Array(current).join() !== keyBytes(publicKey).join()) {
    await subscription.unsubscribe()
    subscription = null
  }
  try {
    subscription ??= await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(publicKey) })
  } catch {
    return 'Este navegador no dejó activar las notificaciones.'
  }

  const response = await fetch('/api/push/subscription', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ subscription: subscription.toJSON(), ...prefs, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  }).catch(() => null)
  if (!response) return 'No hay conexión. Probá de nuevo.'
  if (!response.ok) return `No se pudieron guardar los recordatorios (${await serverError(response)}).`
  writePrefs(prefs, true)
  return null
}

export async function disableReminders(): Promise<string | null> {
  const registration = await navigator.serviceWorker.ready
  const subscription = await registration.pushManager.getSubscription()
  if (subscription) {
    const response = await fetch('/api/push/subscription', {
      method: 'DELETE',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ endpoint: subscription.endpoint }),
    }).catch(() => null)
    if (!response?.ok) return 'No hay conexión. Probá de nuevo.'
    await subscription.unsubscribe()
  }
  // Se conservan el modo y el horario para cuando se vuelvan a activar.
  const saved = readPrefs()
  if (saved) writePrefs(saved, false)
  return null
}

/** Manda ya un aviso de prueba a este dispositivo. Devuelve un mensaje de error, o `null`. */
export async function sendTestReminder(): Promise<string | null> {
  const registration = await navigator.serviceWorker.ready
  const subscription = await registration.pushManager.getSubscription()
  if (!subscription) return 'Este dispositivo no tiene recordatorios activos. Apagalos y volvé a activarlos.'
  const response = await fetch('/api/push/test', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ endpoint: subscription.endpoint }),
  }).catch(() => null)
  if (!response) return 'No hay conexión. Probá de nuevo.'
  if (!response.ok) return `No se pudo mandar la prueba (${await serverError(response)}).`
  return null
}

/** Preferencias guardadas, solo si los recordatorios están activos y el dispositivo sigue suscripto. */
export async function currentPrefs(): Promise<ReminderPrefs | null> {
  if (pushSupport() !== 'ok' || !readStored()?.enabled) return null
  const registration = await navigator.serviceWorker.getRegistration()
  const subscription = await registration?.pushManager.getSubscription()
  return subscription && Notification.permission === 'granted' ? readPrefs() : null
}

let resynced = false

/**
 * Si los recordatorios están activos en este dispositivo, vuelve a dejarlos
 * registrados en el servidor con el modo y el horario guardados: la suscripción
 * puede haber vencido o el servidor haberla dado de baja. No pide permiso ni
 * hace nada si el usuario los apagó o el permiso ya no está. Una vez por carga.
 */
export async function resyncReminders(force = false): Promise<void> {
  if (resynced && !force) return
  const stored = readStored()
  if (!stored?.enabled || pushSupport() !== 'ok' || Notification.permission !== 'granted') return
  resynced = true
  await enableReminders({ mode: stored.mode, dayEnd: stored.dayEnd }).catch(() => null)
}
