/** Resumen de un período (una semana, un mes, lo que sea) para compartir con la nutricionista. */
import { addDays, parseISODate } from './dates'
import {
  ONLY_ADDED_NOTE,
  planDeviation,
  planForDate,
  scoreEntries,
  supplementsFor,
  waterStats,
  weekRows,
  weekScore,
  type Score,
  type WaterStats,
} from './tracking'
import type { AppData } from './types'

/** Un día cuenta como "bien encaminado" desde este cumplimiento. */
export const GOOD_DAY = 0.75

export interface TrainingSummary {
  /** Veces por semana; 0 = sin objetivo. */
  goal: number
  /** Total del período. */
  count: number
  /** El período cae dentro de una sola semana (lunes a domingo). */
  singleWeek: boolean
  /** Semanas completas (lunes a domingo) dentro del período, con sus entrenamientos. */
  weeks: { from: string; count: number }[]
}

export interface PeriodSummary {
  from: string
  to: string
  dates: string[]
  score: Score
  /** Cumplimiento de cada día; `ratio` es `null` si no se registró nada. */
  days: { date: string; score: Score; trained: boolean }[]
  /** Semanas de lunes a domingo, recortadas al período (las de los bordes pueden quedar cortas). */
  weeks: { dates: string[]; score: Score }[]
  goodDays: number
  /** Lo que más se alejó del plan (etiqueta de la comida), o `null` si todo fue como el plan. */
  hardest: string | null
  /** Lo único que se alejó del plan fueron las comidas agregadas. */
  onlyAddedOff: boolean
  /** El fin de semana costó bastante más que entre semana. */
  weekendWorse: boolean
  water: { met: number; days: number; liters: number; stats: WaterStats | null } | null
  supplements: { complete: number; days: number } | null
  training: TrainingSummary
  planName: string
  /** Lo que se comió (sin las salteadas): qué tan parecido al plan fue. `ratio` es `null` si no se comió nada registrado. */
  eaten: { count: number; ratio: number | null }
  /** Comidas salteadas sobre las registradas, y la comida del plan que más se salteó (si se salteó más de una vez). */
  skipped: { count: number; logged: number; top: { label: string; count: number } | null }
}

const isWeekend = (date: string) => [0, 6].includes(parseISODate(date).getDay())
const isMonday = (date: string) => parseISODate(date).getDay() === 1

export function periodDates(from: string, to: string): string[] {
  const dates: string[] = []
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date)
  return dates
}

/** Entrenamientos que lleva la semana (lunes a domingo) de `date`, hasta ese día inclusive. */
export function weekTraining(data: AppData, date: string): number {
  const weekday = (parseISODate(date).getDay() + 6) % 7
  return periodDates(addDays(date, -weekday), date).filter((day) => data.days[day]?.trained).length
}

export const trainingGoal = (data: AppData) => data.settings?.trainingGoal ?? 0

function trainingSummary(data: AppData, dates: string[]): TrainingSummary {
  const trained = (date: string) => Boolean(data.days[date]?.trained)
  const weeks: { from: string; count: number }[] = []
  dates.forEach((date, index) => {
    const week = dates.slice(index, index + 7)
    if (isMonday(date) && week.length === 7) weeks.push({ from: date, count: week.filter(trained).length })
  })
  const first = dates[0]!
  const weekday = (parseISODate(first).getDay() + 6) % 7
  return {
    goal: trainingGoal(data),
    count: dates.filter(trained).length,
    singleWeek: dates.at(-1)! <= addDays(first, 6 - weekday),
    weeks,
  }
}

export function periodSummary(data: AppData, from: string, to: string): PeriodSummary {
  const dates = periodDates(from, to)
  const rows = weekRows(data, dates)
  const score = weekScore(rows)
  const days = dates.map((date, index) => ({
    date,
    score: scoreEntries(rows.flatMap((row) => row.entries[index]!)),
    trained: Boolean(data.days[date]?.trained),
  }))
  const groups: string[][] = []
  for (const date of dates) {
    if (!groups.length || isMonday(date)) groups.push([])
    groups.at(-1)!.push(date)
  }
  const weeks = groups.map((group) => ({ dates: group, score: weekScore(weekRows(data, group)) }))

  const eatenCount = score.logged - score.counts.skipped
  const topSkipped = rows
    .filter((row) => !row.isAdded && row.score.counts.skipped >= 2)
    .reduce<{ label: string; count: number } | null>(
      (top, row) => (!top || row.score.counts.skipped > top.count ? { label: row.label, count: row.score.counts.skipped } : top),
      null,
    )

  const deviation = planDeviation(rows)
  const hardest = deviation.hardest?.label ?? null
  const part = (weekend: boolean) => weekScore(weekRows(data, dates.filter((date) => isWeekend(date) === weekend)))
  const weekday = part(false)
  const weekend = part(true)
  const weekendWorse = weekday.ratio !== null && weekend.ratio !== null && weekday.ratio - weekend.ratio > 0.08

  const waterDays = dates.filter((date) => planForDate(data, date).waterLiters > 0)
  const water = waterDays.length
    ? {
        days: waterDays.length,
        met: waterDays.filter((date) => (data.days[date]?.waterMl ?? 0) >= planForDate(data, date).waterLiters * 1000).length,
        liters: planForDate(data, to).waterLiters,
        stats: waterStats(data, dates),
      }
    : null

  const supplementDays = dates.filter((date) => supplementsFor(data, date).length > 0)
  const supplements = supplementDays.length
    ? {
        days: supplementDays.length,
        complete: supplementDays.filter((date) => {
          const taken = new Set(data.days[date]?.supplements ?? [])
          return supplementsFor(data, date).every((entry) => taken.has(entry.id))
        }).length,
      }
    : null

  return {
    from,
    to,
    dates,
    score,
    days,
    weeks,
    goodDays: days.filter((day) => day.score.ratio !== null && day.score.ratio >= GOOD_DAY).length,
    hardest,
    onlyAddedOff: deviation.onlyAdded,
    weekendWorse,
    water,
    supplements,
    training: trainingSummary(data, dates),
    planName: planForDate(data, to).name,
    eaten: { count: eatenCount, ratio: eatenCount ? score.points / eatenCount : null },
    skipped: { count: score.counts.skipped, logged: score.logged, top: topSkipped },
  }
}

/** Textos de la tarjeta para compartir. */
export interface CardCopy {
  eyebrow: string
  title: string
  /** 0 a 100, o `null` si no hay nada registrado. */
  percent: number | null
  note: string
  training: { value: string; label: string; weeks: boolean[] }
}

export function cardCopy(summary: PeriodSummary, range: string): CardCopy {
  const length = summary.dates.length
  const span = summary.training.singleWeek && length >= 5 ? 'Mi semana' : length >= 28 && length <= 31 ? 'Mi mes' : `Mis ${length} días`
  const title = summary.score.logged ? `${summary.goodDays} de ${length} días bien encaminados` : 'Sin registros en este período'
  const note = summary.hardest
    ? `Lo que más se alejó del plan: ${summary.hardest.toLowerCase()}${summary.weekendWorse ? ', sobre todo el fin de semana' : ''}.`
    : summary.onlyAddedOff
      ? ONLY_ADDED_NOTE
      : summary.score.ratio === 1
        ? 'Todo lo registrado fue como el plan.'
        : ''
  return {
    eyebrow: `${span} · ${range}`,
    title,
    percent: summary.eaten.ratio === null ? null : Math.round(summary.eaten.ratio * 100),
    note,
    training: trainingCopy(summary.training),
  }
}

export function trainingCopy({ goal, count, singleWeek, weeks }: TrainingSummary): CardCopy['training'] {
  const times = (n: number) => (n === 1 ? 'entrenamiento' : 'entrenamientos')
  if (!goal) {
    // Sin objetivo: cuántos por semana, contando solo semanas completas.
    if (singleWeek || !weeks.length) return { value: String(count), label: times(count), weeks: [] }
    const counts = weeks.map((week) => week.count)
    const low = Math.min(...counts)
    const high = Math.max(...counts)
    return {
      value: low === high ? String(low) : `${low} a ${high}`,
      label: `${high === 1 ? 'entreno' : 'entrenos'} por semana`,
      weeks: [],
    }
  }
  if (singleWeek) {
    // "5/4" se lee raro: si lo cumplió, el número solo y el objetivo en palabras.
    return count >= goal
      ? { value: String(count), label: `entrenos · cumpliste el objetivo de ${goal}`, weeks: [] }
      : { value: `${count} de ${goal}`, label: 'entrenos de la semana', weeks: [] }
  }
  if (!weeks.length) return { value: String(count), label: `${times(count)} · objetivo ${goal} por semana`, weeks: [] }
  const met = weeks.map((week) => week.count >= goal)
  return {
    value: `${met.filter(Boolean).length}/${weeks.length}`,
    label: `${weeks.length === 1 ? 'semana' : 'semanas'} con ${goal} o más entrenos`,
    weeks: met,
  }
}
