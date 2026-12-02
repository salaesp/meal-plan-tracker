/**
 * Recordatorios: suscripción de cada dispositivo, marcar una comida desde la
 * notificación y la tarea programada que decide qué mandar (cada 30 minutos,
 * ver `triggers` en wrangler.jsonc).
 */
import { isISODate } from '../src/domain/dates'
import { dueReminder, isTimeZone, localNow, REMINDER_MODES, type ReminderMode } from '../src/domain/reminders'
import { parseTime } from '../src/domain/schedule'
import { applyStatus, planForDate } from '../src/domain/tracking'
import type { Status } from '../src/domain/types'
import { parseData } from '../src/store/storage'
import { jsonError, type D1 } from './auth'
import { deliverPush, isPushEndpoint, type VapidKeys } from './webpush'

export interface PushEnv {
  DB?: D1
  VAPID_PUBLIC_KEY?: string
  VAPID_PRIVATE_KEY?: string
  /** Contacto para los servicios de push (`mailto:` o URL). Sin valor, la URL de la app. */
  VAPID_SUBJECT?: string
  BETTER_AUTH_URL?: string
}

/** Dispositivos por persona, como máximo. */
const MAX_SUBSCRIPTIONS = 10

const noStore = { 'cache-control': 'no-store' }

export function vapidKeys(env: PushEnv): VapidKeys | null {
  const subject = env.VAPID_SUBJECT || env.BETTER_AUTH_URL
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !subject) return null
  return { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject }
}

const sameOrigin = (request: Request) => {
  const origin = request.headers.get('origin')
  return !origin || origin === new URL(request.url).origin
}

async function readJson(request: Request): Promise<Record<string, unknown> | null> {
  const text = await request.text()
  if (text.length > 4000) return null
  try {
    const body: unknown = JSON.parse(text)
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  } catch {
    return null
  }
}

const isKey = (value: unknown, bytes: number): value is string =>
  typeof value === 'string' && /^[A-Za-z0-9_-]+={0,2}$/.test(value) && value.length <= Math.ceil((bytes * 4) / 3) + 2

/** GET /api/push/key — clave pública para suscribirse. */
export function handlePushKey(env: PushEnv): Response {
  const vapid = vapidKeys(env)
  if (!vapid) return jsonError(503, 'Los recordatorios no están configurados.')
  return Response.json({ publicKey: vapid.publicKey }, { headers: noStore })
}

/** PUT /api/push/subscription — alta o cambio de preferencias de este dispositivo. */
export async function handleSubscribe(request: Request, env: PushEnv, userId: string): Promise<Response> {
  if (!env.DB) return jsonError(500, 'Falta la base de datos.')
  if (!sameOrigin(request)) return jsonError(403, 'Origen no permitido.')
  const body = await readJson(request)
  const subscription = body?.subscription as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown } } | undefined
  const endpoint = subscription?.endpoint
  const p256dh = subscription?.keys?.p256dh
  const auth = subscription?.keys?.auth
  let mode = body?.mode
  let dayEnd = body?.dayEnd
  let timeZone = body?.timeZone
  // Cambio de suscripción desde el service worker (que no conoce las preferencias):
  // el dispositivo conserva las de la anterior.
  const oldEndpoint = typeof body?.oldEndpoint === 'string' ? body.oldEndpoint : null
  if (oldEndpoint && mode === undefined) {
    try {
      const old = (await env.DB.prepare('select mode, day_end, time_zone from push_subscription where endpoint = ? and user_id = ?')
        .bind(oldEndpoint, userId)
        .first()) as { mode: string; day_end: string; time_zone: string } | null
      if (old) {
        mode = old.mode
        dayEnd = old.day_end
        timeZone = old.time_zone
      }
    } catch {
      // Sigue y falla abajo por datos inválidos.
    }
  }
  if (
    !isPushEndpoint(endpoint) ||
    !isKey(p256dh, 65) ||
    !isKey(auth, 16) ||
    !REMINDER_MODES.includes(mode as ReminderMode) ||
    typeof dayEnd !== 'string' ||
    parseTime(dayEnd) === null ||
    !isTimeZone(timeZone)
  ) {
    return jsonError(400, 'Datos inválidos.')
  }
  try {
    const saved = await saveSubscription(env.DB, userId, { endpoint, p256dh, auth, timeZone, mode: mode as ReminderMode, dayEnd })
    if (saved.ok && oldEndpoint && oldEndpoint !== endpoint) {
      await env.DB.prepare('delete from push_subscription where endpoint = ? and user_id = ?').bind(oldEndpoint, userId).run()
    }
    return saved
  } catch (error) {
    // Lo más común: falta aplicar la migración 0003_push (`pnpm db:remote`).
    console.error('push', error instanceof Error ? error.message : error)
    const missing = error instanceof Error && /no such table/i.test(error.message)
    return jsonError(500, missing ? 'Falta aplicar la migración de recordatorios en la base.' : 'No se pudo guardar en la base.')
  }
}

interface NewSubscription {
  endpoint: string
  p256dh: string
  auth: string
  timeZone: string
  mode: ReminderMode
  dayEnd: string
}

async function saveSubscription(db: D1, userId: string, sub: NewSubscription): Promise<Response> {
  const { endpoint, p256dh, auth, timeZone, mode, dayEnd } = sub
  const count = (await db.prepare('select count(*) as total from push_subscription where user_id = ? and endpoint != ?')
    .bind(userId, endpoint)
    .first()) as { total: number } | null
  if ((count?.total ?? 0) >= MAX_SUBSCRIPTIONS) return jsonError(409, 'Hay demasiados dispositivos con recordatorios.')
  // Si el dispositivo estaba con otra cuenta, pasa a esta.
  await db.prepare(
    'insert into push_subscription (endpoint, user_id, p256dh, auth, time_zone, mode, day_end, created_at) values (?, ?, ?, ?, ?, ?, ?, ?) ' +
      'on conflict(endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, ' +
      'time_zone = excluded.time_zone, mode = excluded.mode, day_end = excluded.day_end',
  )
    .bind(endpoint, userId, p256dh, auth, timeZone, mode, dayEnd, Date.now())
    .run()
  return Response.json({ ok: true }, { headers: noStore })
}

/** DELETE /api/push/subscription — apagar los recordatorios de este dispositivo. */
export async function handleUnsubscribe(request: Request, env: PushEnv, userId: string): Promise<Response> {
  if (!env.DB) return jsonError(500, 'Falta la base de datos.')
  if (!sameOrigin(request)) return jsonError(403, 'Origen no permitido.')
  const body = await readJson(request)
  if (typeof body?.endpoint !== 'string') return jsonError(400, 'Datos inválidos.')
  await env.DB.prepare('delete from push_subscription where endpoint = ? and user_id = ?').bind(body.endpoint, userId).run()
  return Response.json({ ok: true }, { headers: noStore })
}

/**
 * POST /api/push/test — manda ya un aviso de prueba a este dispositivo, sin las
 * reglas de cuándo corresponde avisar. Si falla, devuelve lo que respondió el
 * servicio de push.
 */
export async function handleTest(request: Request, env: PushEnv, userId: string, fetcher: typeof fetch = fetch): Promise<Response> {
  if (!env.DB) return jsonError(500, 'Falta la base de datos.')
  if (!sameOrigin(request)) return jsonError(403, 'Origen no permitido.')
  const vapid = vapidKeys(env)
  if (!vapid) return jsonError(503, 'Los recordatorios no están configurados en el servidor.')
  const body = await readJson(request)
  if (typeof body?.endpoint !== 'string') return jsonError(400, 'Datos inválidos.')
  const row = (await env.DB.prepare('select endpoint, p256dh, auth, time_zone from push_subscription where endpoint = ? and user_id = ?')
    .bind(body.endpoint, userId)
    .first()) as Pick<SubscriptionRow, 'endpoint' | 'p256dh' | 'auth' | 'time_zone'> | null
  if (!row) return jsonError(404, 'El servidor no tiene registrado este dispositivo. Apagá y volvé a activar los recordatorios.')
  const { date } = localNow(row.time_zone, Date.now())
  const message = {
    key: 'prueba',
    date,
    title: 'Recordatorio de prueba',
    body: 'Si ves esto, los recordatorios llegan a este dispositivo.',
    url: '#/',
  }
  let outcome
  try {
    outcome = await deliverPush(row, message, vapid, fetcher)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    console.error('push', reason)
    return jsonError(502, `No se pudo mandar: ${reason}`)
  }
  if (outcome.result === 'sent') return Response.json({ ok: true }, { headers: noStore })
  const detail = `${outcome.status}${outcome.detail ? `: ${outcome.detail}` : ''}`
  console.error('push', `prueba rechazada (${detail})`)
  if (outcome.result === 'gone') {
    await env.DB.prepare('delete from push_subscription where endpoint = ?').bind(row.endpoint).run()
    return jsonError(410, `La suscripción de este dispositivo venció (${detail}). Volvé a activar los recordatorios.`)
  }
  return jsonError(502, `El servicio de push rechazó el envío (${detail}).`)
}

const MARKABLE: readonly Status[] = ['done', 'partial', 'failed']

/** POST /api/push/mark — marcar una comida con los botones de la notificación. */
export async function handleMark(request: Request, env: PushEnv, userId: string): Promise<Response> {
  if (!env.DB) return jsonError(500, 'Falta la base de datos.')
  if (!sameOrigin(request)) return jsonError(403, 'Origen no permitido.')
  const body = await readJson(request)
  const { date, mealId, status } = body ?? {}
  if (!isISODate(date) || typeof mealId !== 'string' || !MARKABLE.includes(status as Status)) {
    return jsonError(400, 'Datos inválidos.')
  }
  const row = (await env.DB.prepare('select data from user_data where user_id = ?').bind(userId).first()) as
    | { data: string }
    | null
  const data = row ? parseData(row.data) : null
  if (!data) return jsonError(404, 'No hay datos.')
  if (!planForDate(data, date).meals.some((meal) => meal.id === mealId)) return jsonError(400, 'Esa comida no está en el plan.')
  const now = Date.now()
  const next = { ...applyStatus(data, date, mealId, status as Status), updatedAt: now }
  await env.DB.prepare('update user_data set data = ?, updated_at = ? where user_id = ?')
    .bind(JSON.stringify(next), now, userId)
    .run()
  return Response.json({ ok: true }, { headers: noStore })
}

interface SubscriptionRow {
  endpoint: string
  user_id: string
  p256dh: string
  auth: string
  time_zone: string
  mode: ReminderMode
  day_end: string
  sent_day: string | null
  sent_keys: string
}

/**
 * Tarea programada: para cada dispositivo suscripto, manda el recordatorio que
 * corresponda (como mucho uno por vuelta). Devuelve cuántos mandó.
 */
export async function runReminders(env: PushEnv, now = Date.now(), fetcher: typeof fetch = fetch): Promise<number> {
  const vapid = vapidKeys(env)
  if (!vapid || !env.DB) return 0
  const { results } = (await env.DB.prepare('select * from push_subscription').all()) as { results: SubscriptionRow[] }
  if (!results.length) return 0

  const dataByUser = new Map<string, ReturnType<typeof parseData>>()
  let sentCount = 0
  for (const row of results) {
    // Un error con un dispositivo no frena los avisos del resto.
    try {
      if (!dataByUser.has(row.user_id)) {
        const stored = (await env.DB.prepare('select data from user_data where user_id = ?').bind(row.user_id).first()) as
          | { data: string }
          | null
        dataByUser.set(row.user_id, stored ? parseData(stored.data) : null)
      }
      const data = dataByUser.get(row.user_id)
      if (!data) continue
      const { date, hour } = localNow(row.time_zone, now)
      const sent = row.sent_day === date ? row.sent_keys.split(',').filter(Boolean) : []
      const reminder = dueReminder(data, date, hour, { mode: row.mode, dayEnd: row.day_end }, sent)
      if (!reminder) continue

      let outcome
      try {
        outcome = await deliverPush(row, reminder, vapid, fetcher)
      } catch (error) {
        console.error('push', error instanceof Error ? error.message : error)
        continue
      }
      const { result } = outcome
      if (result === 'gone') {
        await env.DB.prepare('delete from push_subscription where endpoint = ?').bind(row.endpoint).run()
      } else if (result === 'sent') {
        sentCount += 1
        await env.DB.prepare('update push_subscription set sent_day = ?, sent_keys = ? where endpoint = ?')
          .bind(date, [...sent, reminder.key].join(','), row.endpoint)
          .run()
      } else {
        console.error('push', `el servicio de push rechazó el envío (${outcome.status}${outcome.detail ? `: ${outcome.detail}` : ''})`)
      }
    } catch (error) {
      console.error('push', error instanceof Error ? error.message : error)
    }
  }
  return sentCount
}
