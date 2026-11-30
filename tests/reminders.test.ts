import { describe, expect, it } from 'vitest'
import { seedPlan } from '../src/data/seedPlan'
import { dueReminder, localNow, pendingSummary, type ReminderPrefs } from '../src/domain/reminders'
import { applyStatus, changeWater, setItem } from '../src/domain/tracking'
import { initialData } from '../src/store/storage'

const DATE = '2026-03-02'
const normal: ReminderPrefs = { mode: 'normal', dayEnd: '22:30' }
const minimo: ReminderPrefs = { mode: 'minimo', dayEnd: '22:30' }

// Desayuno 8, almuerzo 13, merienda 17, cena 21 (horarios sugeridos).
const start = () => initialData(seedPlan, DATE, { mealTimes: {}, onboardedAt: DATE })

describe('recordatorios', () => {
  it('avisa una comida 1 h después de su horario si no está marcada', () => {
    expect(dueReminder(start(), DATE, 13.5, normal, [])).toBeNull()
    const reminder = dueReminder(start(), DATE, 14, normal, [])
    expect(reminder).toMatchObject({ key: 'comida:almuerzo', mealId: 'almuerzo', title: '¿Cómo te fue con el almuerzo?' })
    expect(reminder?.actions?.map((entry) => entry.action)).toEqual(['done', 'partial'])
    expect(reminder?.url).toBe(`#/comida/${DATE}/almuerzo`)
  })

  it('no avisa lo que ya está registrado ni lo que ya mandó', () => {
    const marked = applyStatus(start(), DATE, 'almuerzo', 'failed')
    expect(dueReminder(marked, DATE, 14, normal, [])).toBeNull()
    expect(dueReminder(start(), DATE, 14.5, normal, ['comida:almuerzo'])).toBeNull()
  })

  it('pasada la ventana ya no avisa (por ejemplo, al activar tarde)', () => {
    expect(dueReminder(start(), DATE, 15.5, normal, [])).toBeNull()
  })

  it('como mucho dos avisos por comida en el día', () => {
    expect(dueReminder(start(), DATE, 18, normal, ['comida:desayuno', 'comida:almuerzo'])).toBeNull()
    expect(dueReminder(start(), DATE, 18, normal, ['comida:desayuno'])?.key).toBe('comida:merienda')
  })

  it('la cena queda para el cierre del día', () => {
    expect(dueReminder(start(), DATE, 22, normal, [])).toBeNull()
  })

  it('el modo mínimo solo manda el cierre del día', () => {
    expect(dueReminder(start(), DATE, 14, minimo, [])).toBeNull()
    expect(dueReminder(start(), DATE, 22.5, minimo, [])?.key).toBe('cierre')
  })

  it('el cierre resume lo pendiente y no sale si está todo', () => {
    const reminder = dueReminder(start(), DATE, 22.5, minimo, [])
    expect(reminder?.body).toBe('Te quedó sin marcar: 6 comidas y el agua.')
    expect(reminder?.url).toBe(`#/dia/${DATE}`)
    expect(dueReminder(start(), DATE, 23, minimo, ['cierre'])).toBeNull()

    let full = changeWater(start(), DATE, 2000)
    for (const key of ['desayuno', 'almuerzo', 'almuerzo:dessert', 'merienda', 'cena', 'cena:dessert', 'colacion-1', 'colacion-2']) {
      full = setItem(full, DATE, key, { status: 'done' })
    }
    expect(pendingSummary(full, DATE)).toEqual([])
    expect(dueReminder(full, DATE, 22.5, minimo, [])).toBeNull()
  })

  it('respeta la hora de cierre elegida', () => {
    expect(dueReminder(start(), DATE, 22.5, { mode: 'minimo', dayEnd: '23:00' }, [])).toBeNull()
    expect(dueReminder(start(), DATE, 23, { mode: 'minimo', dayEnd: '23:00' }, [])?.key).toBe('cierre')
  })

  it('deja de avisar si hace días que no se registra nada', () => {
    const old = setItem(start(), '2026-02-20', 'cena', { status: 'done' })
    expect(dueReminder(old, DATE, 22.5, minimo, [])).toBeNull()
    const recent = setItem(start(), '2026-02-28', 'cena', { status: 'done' })
    expect(dueReminder(recent, DATE, 22.5, minimo, [])?.key).toBe('cierre')
  })

  it('no avisa antes de terminar la bienvenida ni de madrugada', () => {
    const fresh = initialData(seedPlan, DATE)
    expect(dueReminder(fresh, DATE, 22.5, minimo, [])).toBeNull()
    expect(dueReminder(start(), DATE, 7.5, normal, [])).toBeNull()
  })

  it('avisa a cuentas con registros de antes de la bienvenida (sin onboardedAt)', () => {
    const legacy = setItem(initialData(seedPlan, DATE), DATE, 'desayuno', { status: 'done' })
    expect(legacy.settings?.onboardedAt).toBeUndefined()
    expect(dueReminder(legacy, DATE, 22.5, minimo, [])?.key).toBe('cierre')
  })

  it('calcula la fecha y hora local de la zona horaria', () => {
    // 01:30 UTC del 3 de marzo = 22:30 del 2 de marzo en Buenos Aires.
    expect(localNow('America/Argentina/Buenos_Aires', Date.UTC(2026, 2, 3, 1, 30))).toEqual({ date: DATE, hour: 22.5 })
  })
})
