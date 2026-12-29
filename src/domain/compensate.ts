/** Qué faltó hoy y con qué opciones del propio plan se puede compensar durante el día. */
import { foodUnits, shortOption } from './equivalences'
import { KIND_LABELS, mealParts, partState, statusFromParts, type FoodKind, type MealPart } from './parts'
import { isLogged, orderedMains, snackMeals, type MealTimes } from './schedule'
import { dayLog, planForDate, setItem } from './tracking'
import type { AppData, DayLog, Makeup, Meal, PartLog, Plan } from './types'

export interface MissingPart {
  meal: Meal
  part: MealPart & { kind: FoodKind }
  makeup?: Makeup
}

export interface Idea {
  id: string
  text: string
  meal: Meal
  /** Partes que cubre, por clave, y si alcanza para toda la porción. */
  covers: Record<string, Makeup['covers']>
}

export interface IdeaGroup {
  title: string
  ideas: Idea[]
}

const MAX_SNACK_IDEAS = 3
/** Desde acá se considera que la porción quedó cubierta. */
const ENOUGH = 0.9
/** Opciones que el plan pide limitar: no se sugieren para compensar. */
const OCCASIONAL = /baja frec|ocasional|deshidratad|turr[oó]n/i

/** Partes compensables que no se comieron, de las comidas desglosadas del día. */
export function missingParts(plan: Plan, log: DayLog): MissingPart[] {
  return plan.meals.flatMap((meal) => {
    const parts = log.items[meal.id]?.parts
    if (!parts) return []
    return mealParts(meal).flatMap((part) =>
      part.kind && partState(parts, part.key) === 'none'
        ? [{ meal, part: { ...part, kind: part.kind }, ...(parts[part.key]?.makeup ? { makeup: parts[part.key]!.makeup } : {}) }]
        : [],
    )
  })
}

/** Tamaño de la porción que faltó: el de la primera opción del plan que se pueda medir. */
function portion(part: MissingPart['part']): number | null {
  const texts = part.section.options.map(shortOption)
  if (part.section.quantity) texts.unshift(...texts.map((text) => `${part.section.quantity} ${text}`))
  for (const text of texts) {
    const units = foodUnits(text)[part.kind]
    if (units) return units
  }
  return null
}

/** Ideas para lo que faltó en una comida: opciones de las colaciones libres o sumarlo a otra comida. */
export function compensationIdeas(plan: Plan, log: DayLog, mealId: string, times?: MealTimes): IdeaGroup[] {
  const missing = missingParts(plan, log).filter((entry) => entry.meal.id === mealId)
  const snack = snackMeals(plan).find((meal) => !isLogged(log, meal))
  const snackIdeas: Idea[] = []
  for (const option of snack?.sections.flatMap((section) => section.options) ?? []) {
    if (OCCASIONAL.test(option)) continue
    const text = shortOption(option)
    const units = foodUnits(text)
    const covers: Idea['covers'] = {}
    for (const { part } of missing) {
      const value = units[part.kind]
      if (!value) continue
      const whole = portion(part)
      covers[part.key] = whole !== null && value / whole >= ENOUGH ? 'all' : 'part'
    }
    if (Object.keys(covers).length) snackIdeas.push({ id: `${snack!.id}:${text}`, text, meal: snack!, covers })
  }

  const mains = orderedMains(plan, times).map((entry) => entry.meal)
  const later = mains.slice(mains.findIndex((meal) => meal.id === mealId) + 1).filter((meal) => !log.items[meal.id]?.status)
  const groups: IdeaGroup[] = []
  const joint = snackIdeas.filter((idea) => Object.keys(idea.covers).length > 1)
  if (joint.length) {
    const labels = missing.filter(({ part }) => joint[0]!.covers[part.key]).map(({ part }) => part.label)
    groups.push({
      title: `${labels.map((label, index) => (index ? label.toLocaleLowerCase('es') : label)).join(' y ')} juntos`,
      ideas: joint.slice(0, MAX_SNACK_IDEAS),
    })
  }
  for (const { part } of missing) {
    const ideas = snackIdeas
      .filter((idea) => idea.covers[part.key] && Object.keys(idea.covers).length === 1)
      .slice(0, MAX_SNACK_IDEAS)
    const same = (meal: Meal) => mealParts(meal).find((other) => other.kind === part.kind)
    // Mejor donde el plan ofrece lo mismo (merienda para el desayuno); si no, en la próxima que tenga ese grupo.
    const target =
      later.find((meal) => same(meal)?.section.options[0] === part.section.options[0]) ?? later.find((meal) => same(meal))
    if (target) {
      const food = shortOption(part.section.options[0] ?? KIND_LABELS[part.kind])
      ideas.push({
        id: `${target.id}:${part.key}`,
        text: `Sumar ${food.charAt(0).toLocaleLowerCase('es') + food.slice(1)}`,
        meal: target,
        covers: { [part.key]: 'all' },
      })
    }
    if (ideas.length) groups.push({ title: `Faltó ${part.label.toLocaleLowerCase('es')}`, ideas })
  }
  return groups
}

/** Guarda las partes de una comida y deduce su estado. Lo no marcado queda como no comido. */
export function setParts(data: AppData, date: string, mealId: string, parts: Record<string, PartLog>): AppData {
  const meal = planForDate(data, date).meals.find((entry) => entry.id === mealId)
  if (!meal) return data
  const clean: Record<string, PartLog> = {}
  for (const part of mealParts(meal)) {
    const state = partState(parts, part.key)
    const entry = parts[part.key]
    const text = entry?.text?.trim()
    clean[part.key] = {
      state,
      ...(state === 'similar' && text ? { text } : {}),
      ...(state === 'none' && entry?.makeup ? { makeup: entry.makeup } : {}),
    }
  }
  return setItem(data, date, mealId, { status: statusFromParts(meal, clean), parts: clean })
}

function patchMakeups(
  data: AppData,
  date: string,
  mealId: string,
  change: (key: string, makeup: Makeup | undefined) => Makeup | undefined,
): AppData {
  const parts = dayLog(data, date).items[mealId]?.parts
  if (!parts) return data
  const next = Object.fromEntries(
    Object.entries(parts).map(([key, { makeup, ...rest }]) => {
      const changed = rest.state === 'none' ? change(key, makeup) : undefined
      return [key, { ...rest, ...(changed ? { makeup: changed } : {}) }]
    }),
  )
  return setItem(data, date, mealId, { parts: next })
}

/** Elige una idea para las partes que cubre; elegirla de nuevo la quita. */
export function toggleIdea(data: AppData, date: string, mealId: string, idea: Idea): AppData {
  const parts = dayLog(data, date).items[mealId]?.parts ?? {}
  const keys = Object.keys(idea.covers)
  const chosen = keys.every((key) => parts[key]?.makeup?.id === idea.id)
  // Una idea que cubría dos cosas se suelta entera al cambiar cualquiera de ellas.
  const dropped = new Set(keys.map((key) => parts[key]?.makeup?.id).filter(Boolean))
  return patchMakeups(data, date, mealId, (key, makeup) => {
    if (!chosen && idea.covers[key]) return { id: idea.id, text: idea.text, mealId: idea.meal.id, covers: idea.covers[key] }
    return makeup && dropped.has(makeup.id) ? undefined : makeup
  })
}

/** Marca (o desmarca) como comido lo elegido. Si cubría dos partes, se marcan juntas. */
export function toggleMakeupDone(data: AppData, date: string, mealId: string, partKey: string): AppData {
  const target = dayLog(data, date).items[mealId]?.parts?.[partKey]?.makeup
  if (!target) return data
  return patchMakeups(data, date, mealId, (_key, makeup) =>
    makeup?.id === target.id ? { ...makeup, done: !target.done } : makeup,
  )
}
