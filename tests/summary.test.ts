import { describe, expect, it } from 'vitest'
import { seedPlan } from '../src/data/seedPlan'
import { addDays } from '../src/domain/dates'
import { mergeData } from '../src/domain/merge'
import { cardCopy, periodDates, periodSummary, trainingCopy, weekTraining } from '../src/domain/summary'
import { addMeal, changeWater, checklist, setItem, setTrainingGoal, toggleTrained, waterStats, weekSummary } from '../src/domain/tracking'
import type { AppData } from '../src/domain/types'
import { initialData, parseData } from '../src/store/storage'

// 2026-11-02 es lunes.
const MONDAY = '2026-11-02'
const base = () => initialData(seedPlan, '2026-10-01')

function train(data: AppData, dates: string[]): AppData {
  return dates.reduce((next, date) => toggleTrained(next, date), data)
}

describe('objetivo de entrenamiento', () => {
  it('se limita de 0 a 7', () => {
    expect(setTrainingGoal(base(), 9).settings?.trainingGoal).toBe(7)
    expect(setTrainingGoal(base(), -2).settings?.trainingGoal).toBe(0)
  })

  it('se conserva al guardar y al fusionar, también cuando se quita', () => {
    const withGoal = setTrainingGoal(base(), 3)
    expect(parseData(JSON.stringify(withGoal))?.settings?.trainingGoal).toBe(3)
    const removed = { ...setTrainingGoal(withGoal, 0), updatedAt: 2 }
    expect(mergeData({ ...withGoal, updatedAt: 1 }, removed).settings?.trainingGoal).toBe(0)
    expect(mergeData(removed, { ...withGoal, updatedAt: 1 }).settings?.trainingGoal).toBe(0)
  })

  it('cuenta los entrenamientos de la semana hasta el día', () => {
    const data = train(base(), [MONDAY, addDays(MONDAY, 2), addDays(MONDAY, 4), addDays(MONDAY, 7)])
    expect(weekTraining(data, addDays(MONDAY, 3))).toBe(2)
    expect(weekTraining(data, addDays(MONDAY, 6))).toBe(3)
    expect(weekTraining(data, addDays(MONDAY, 7))).toBe(1)
  })
})

describe('resumen del período', () => {
  it('solo mide el objetivo en semanas completas', () => {
    // Del sábado 31/10 al domingo 29/11: dos días sueltos y cuatro semanas completas.
    let data = setTrainingGoal(base(), 3)
    data = train(data, ['2026-10-31', MONDAY, addDays(MONDAY, 2), addDays(MONDAY, 4), addDays(MONDAY, 8), addDays(MONDAY, 14)])
    const summary = periodSummary(data, '2026-10-31', '2026-11-29')
    expect(summary.training.weeks.map((week) => week.count)).toEqual([3, 1, 1, 0])
    expect(summary.training.count).toBe(6)
    expect(trainingCopy(summary.training)).toEqual({
      value: '1/4',
      label: 'semanas con 3 o más entrenos',
      weeks: [true, false, false, false],
    })
  })

  it('sin objetivo muestra cuántos por semana', () => {
    const data = train(base(), [MONDAY, addDays(MONDAY, 2), addDays(MONDAY, 7), addDays(MONDAY, 9), addDays(MONDAY, 11)])
    const summary = periodSummary(data, MONDAY, addDays(MONDAY, 13))
    expect(trainingCopy(summary.training)).toEqual({ value: '2 a 3', label: 'entrenos por semana', weeks: [] })
  })

  it('dentro de una semana compara contra el objetivo', () => {
    const data = train(setTrainingGoal(base(), 3), [MONDAY, addDays(MONDAY, 2), addDays(MONDAY, 3)])
    const summary = periodSummary(data, MONDAY, addDays(MONDAY, 4))
    expect(summary.training.singleWeek).toBe(true)
    expect(trainingCopy(summary.training)).toEqual({ value: '3', label: 'entrenos · cumpliste el objetivo de 3', weeks: [] })
    expect(trainingCopy({ ...summary.training, count: 5, goal: 4 }).value).toBe('5')
    expect(trainingCopy({ ...summary.training, count: 2 })).toEqual({ value: '2 de 3', label: 'entrenos de la semana', weeks: [] })
    expect(trainingCopy({ ...summary.training, goal: 0 })).toEqual({ value: '3', label: 'entrenamientos', weeks: [] })
  })

  it('arma los textos de la tarjeta', () => {
    const keys = checklist(seedPlan).map((item) => item.key)
    let data = base()
    for (const date of periodDates(MONDAY, addDays(MONDAY, 6))) {
      for (const key of keys) data = setItem(data, date, key, { status: key === 'cena' ? 'failed' : 'done' })
    }
    const summary = periodSummary(data, MONDAY, addDays(MONDAY, 6))
    const copy = cardCopy(summary, '2 – 8 nov')
    expect(copy.eyebrow).toBe('Mi semana · 2 – 8 nov')
    expect(copy.title).toBe('7 de 7 días bien encaminados')
    expect(copy.note).toBe('Lo que más se alejó del plan: cena.')
    expect(copy.percent).toBe(Math.round(((keys.length - 1) / keys.length) * 100))
  })

  it('las comidas agregadas no ganan la frase, y si son lo único fuera del plan lo dice', () => {
    let data = base()
    for (const date of periodDates(MONDAY, addDays(MONDAY, 6))) {
      for (const item of checklist(seedPlan)) data = setItem(data, date, item.key, { status: 'done' })
      data = addMeal(data, date, `x-${date}`, { name: 'Helado', status: 'failed' })
    }
    const summary = periodSummary(data, MONDAY, addDays(MONDAY, 6))
    expect(summary.hardest).toBeNull()
    expect(summary.onlyAddedOff).toBe(true)
    expect(cardCopy(summary, '').note).toBe('Lo único fuera del plan fueron las comidas agregadas.')
  })

  it('lo que no se comió va aparte: no baja el parecido al plan y se cuenta como salteada', () => {
    let data = base()
    for (const date of periodDates(MONDAY, addDays(MONDAY, 6))) {
      for (const item of checklist(seedPlan)) {
        data = setItem(data, date, item.key, { status: item.key === 'cena' ? 'skipped' : 'done' })
      }
    }
    const summary = periodSummary(data, MONDAY, addDays(MONDAY, 6))
    const perDay = checklist(seedPlan).length
    expect(summary.hardest).toBe('Cena')
    expect(summary.score.counts.skipped).toBe(7)
    expect(cardCopy(summary, '').percent).toBe(100)
    expect(summary.eaten.count).toBe(7 * (perDay - 1))
    expect(summary.skipped).toEqual({ count: 7, logged: 7 * perDay, top: { label: 'Cena', count: 7 } })
    expect(cardCopy(summary, '').note).toBe('Lo que más se alejó del plan: cena.')
  })

  it('sin registros lo dice', () => {
    const copy = cardCopy(periodSummary(base(), MONDAY, addDays(MONDAY, 29)), '')
    expect(copy.title).toBe('Sin registros en este período')
    expect(copy.percent).toBeNull()
  })
})

describe('agua del período', () => {
  it('promedia, con mínimo y máximo, solo los días con algo registrado', () => {
    let data = base()
    data = changeWater(data, MONDAY, 1500)
    data = changeWater(data, addDays(MONDAY, 1), 2500)
    // Comida marcada y sin agua: cuenta como 0 L.
    data = toggleTrained(data, addDays(MONDAY, 2))
    // addDays(MONDAY, 3) no tiene nada cargado: no entra.
    const stats = waterStats(data, periodDates(MONDAY, addDays(MONDAY, 3)))
    expect(stats).toEqual({ days: 3, avgMl: 4000 / 3, minMl: 0, maxMl: 2500 })
    expect(periodSummary(data, MONDAY, addDays(MONDAY, 3)).water?.stats).toEqual(stats)
  })

  it('sin días registrados no hay estadística', () => {
    expect(waterStats(base(), [MONDAY])).toBeNull()
  })

  it('va en el texto para la nutricionista', () => {
    let data = changeWater(base(), MONDAY, 1500)
    data = changeWater(data, addDays(MONDAY, 1), 2500)
    expect(weekSummary(data, periodDates(MONDAY, addDays(MONDAY, 1)), addDays(MONDAY, 1))).toContain(
      'Agua: promedio 2 L por día (mín 1,5 L, máx 2,5 L) · 2 días registrados',
    )
  })
})
