/**
 * Qué recordatorio corresponde mandar en un momento dado. Lo usa la tarea
 * programada del Worker, que corre cada 30 minutos.
 *
 * La regla principal: nunca avisar algo que ya está registrado.
 */
import { addDays } from './dates'
import { orderedMains, parseTime } from './schedule'
import { hasLogged, planForDate, supplementsFor } from './tracking'
import type { AppData, Status } from './types'

/** `minimo`: solo el cierre del día. `normal`: además, cada comida sin marcar. */
export type ReminderMode = 'minimo' | 'normal'

export const REMINDER_MODES: readonly ReminderMode[] = ['minimo', 'normal']

export const DEFAULT_DAY_END = '22:30'

/** El aviso de una comida sale este rato después de su horario. */
export const MEAL_DELAY_HOURS = 1
/** Pasado este rato desde que tocaba, un aviso ya no se manda (por ejemplo, al activarlos tarde). */
const WINDOW_HOURS = 1.5
/** Antes de esta hora no se manda nada. */
const QUIET_UNTIL = 8
/** Avisos por comida en un día, como máximo. El cierre del día no cuenta. */
const MAX_MEAL_REMINDERS = 2
/** Sin registrar nada en estos días, se deja de avisar hasta que se vuelva a usar la app. */
const INACTIVE_DAYS = 3

export interface ReminderPrefs {
  mode: ReminderMode
  /** "HH:MM" del cierre del día. */
  dayEnd: string
}

export interface Reminder {
  /** Única en el día: evita mandar dos veces lo mismo. */
  key: string
  date: string
  title: string
  body: string
  /** Hash de la app que se abre al tocarla. */
  url: string
  /** Solo en el aviso de una comida: se puede marcar desde la notificación. */
  mealId?: string
  actions?: { action: Status; title: string }[]
}

/** Hay que dejar de insistir: se registró algo antes, pero nada en los últimos días. */
function inactive(data: AppData, date: string): boolean {
  const logged = Object.keys(data.days).filter((day) => day <= date && hasLogged(data.days[day]))
  if (!logged.length) return false
  return logged.every((day) => day < addDays(date, -INACTIVE_DAYS))
}

/**
 * Ya pasó la bienvenida. Las cuentas con registros de antes de que existiera
 * nunca la vieron y no tienen `onboardedAt`: lo que ya registró alcanza.
 */
function onboarded(data: AppData): boolean {
  return Boolean(data.settings?.onboardedAt) || Object.values(data.days).some((day) => hasLogged(day))
}

function list(parts: string[]): string {
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} y ${parts.at(-1)}` : (parts[0] ?? '')
}

/** Qué quedó sin marcar en el día, en palabras. Vacío si está todo. */
export function pendingSummary(data: AppData, date: string): string[] {
  const plan = planForDate(data, date)
  const log = data.days[date]
  const parts: string[] = []
  // Los postres no se cuentan aparte: son parte de su comida.
  const missing = plan.meals.filter((meal) => !log?.items[meal.id]?.status).length
  if (missing > 0) parts.push(missing === 1 ? '1 comida' : `${missing} comidas`)
  if (plan.waterLiters > 0 && (log?.waterMl ?? 0) < plan.waterLiters * 1000) parts.push('el agua')
  const supplements = supplementsFor(data, date)
  const taken = log?.supplements ?? []
  if (supplements.some((entry) => !taken.includes(entry.id))) parts.push('los suplementos')
  return parts
}

/**
 * Recordatorio a mandar ahora, o `null`. `hour` es la hora local con decimales
 * y `sent`, las claves ya mandadas ese día.
 */
export function dueReminder(
  data: AppData,
  date: string,
  hour: number,
  prefs: ReminderPrefs,
  sent: readonly string[],
): Reminder | null {
  if (hour < QUIET_UNTIL || !onboarded(data) || inactive(data, date)) return null
  const dayEnd = parseTime(prefs.dayEnd) ?? parseTime(DEFAULT_DAY_END)!

  if (hour >= dayEnd) {
    if (sent.includes('cierre') || hour >= dayEnd + WINDOW_HOURS) return null
    const pending = pendingSummary(data, date)
    if (!pending.length) return null
    return {
      key: 'cierre',
      date,
      title: 'Cierre del día',
      body: `Te quedó sin marcar: ${list(pending)}.`,
      url: `#/dia/${date}`,
    }
  }

  if (prefs.mode !== 'normal') return null
  if (sent.filter((key) => key.startsWith('comida:')).length >= MAX_MEAL_REMINDERS) return null
  const plan = planForDate(data, date)
  const items = data.days[date]?.items ?? {}
  // La más reciente primero: si se juntan dos, la anterior queda para el cierre del día.
  const due = orderedMains(plan, data.settings?.mealTimes ?? {})
    .map((entry) => ({ ...entry, at: entry.hour + MEAL_DELAY_HOURS }))
    .filter((entry) => entry.at <= hour && hour < entry.at + WINDOW_HOURS)
    // Lo que toca cerca del cierre del día ya lo cubre ese aviso.
    .filter((entry) => entry.at < dayEnd - 0.5)
    .reverse()
  for (const { meal } of due) {
    const key = `comida:${meal.id}`
    if (sent.includes(key) || items[meal.id]?.status) continue
    return {
      key,
      date,
      mealId: meal.id,
      title: `¿Cómo te fue con ${articleFor(meal.name)}?`,
      body: 'Marcalo desde acá o tocá para abrir la app.',
      url: `#/comida/${date}/${encodeURIComponent(meal.id)}`,
      actions: [
        { action: 'done', title: 'Según el plan' },
        { action: 'partial', title: 'Más o menos' },
      ],
    }
  }
  return null
}

/** "el almuerzo", "la cena"; para nombres desconocidos, el nombre solo. */
function articleFor(name: string): string {
  const lower = name.trim().toLowerCase()
  if (['desayuno', 'almuerzo', 'almuerzo tardío'].includes(lower)) return `el ${lower}`
  if (['merienda', 'cena', 'comida'].includes(lower)) return `la ${lower}`
  return name.trim()
}

/** Fecha (YYYY-MM-DD) y hora local con decimales en una zona horaria. */
export function localNow(timeZone: string, now: number): { date: string; hour: number } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    })
      .formatToParts(new Date(now))
      .map((part) => [part.type, part.value]),
  )
  return { date: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour) + Number(parts.minute) / 60 }
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 64) return false
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value })
    return true
  } catch {
    return false
  }
}
