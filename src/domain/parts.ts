/**
 * Partes de una comida (bebida, carbohidrato, proteína…): salen de las secciones del plan y cada
 * una se marca por separado cuando la comida no fue tal cual.
 */
import { slugify } from './parsing'
import type { ItemLog, Meal, PartLog, PartState, Section, Status } from './types'

/** Grupos que se pueden compensar en otro momento del día. */
export type FoodKind = 'carb' | 'protein' | 'fruit' | 'veg'

export const KIND_LABELS: Record<FoodKind, string> = {
  carb: 'Carbohidrato',
  protein: 'Proteína',
  fruit: 'Fruta',
  veg: 'Vegetales',
}

export const PART_STATES: readonly { value: PartState; label: string; status: Status }[] = [
  { value: 'same', label: 'Igual', status: 'done' },
  { value: 'similar', label: 'Parecido', status: 'partial' },
  { value: 'none', label: 'No', status: 'skipped' },
]

export interface MealPart {
  key: string
  label: string
  /** `null`: no se compensa (bebida, condimentos, títulos que no se reconocen). */
  kind: FoodKind | null
  section: Section
}

/** Grupo de una sección según su título. */
export function sectionKind(title: string): FoodKind | null {
  const slug = slugify(title)
  if (/protein/.test(slug)) return 'protein'
  if (/hidrato|cereal|almidon|^base$/.test(slug)) return 'carb'
  if (/fruta/.test(slug)) return 'fruit'
  if (/vegetal|verdura|ensalada/.test(slug)) return 'veg'
  return null
}

/** Partes de una comida principal. Vacío si no tiene al menos dos: no hay qué desglosar. */
export function mealParts(meal: Meal): MealPart[] {
  if (meal.kind !== 'meal' || meal.sections.length < 2) return []
  const kinds = meal.sections.map((section) => sectionKind(section.title))
  const used = new Set<string>()
  return meal.sections.map((section, index) => {
    const base = slugify(section.title)
    let key = base
    for (let n = 2; used.has(key); n += 1) key = `${base}-${n}`
    used.add(key)
    const kind = kinds[index]!
    // Dos secciones del mismo grupo conservan su título para distinguirse.
    const unique = kind && kinds.filter((entry) => entry === kind).length === 1
    return { key, label: unique ? KIND_LABELS[kind] : section.title, kind, section }
  })
}

/** Lo que no se marcó queda como que no se comió. */
export const partState = (parts: ItemLog['parts'], key: string): PartState => parts?.[key]?.state ?? 'none'

/** Estado de la comida según sus partes: todas iguales, ninguna, o una mezcla. */
export function statusFromParts(meal: Meal, parts: Record<string, PartLog>): Status {
  const states = mealParts(meal).map((part) => partState(parts, part.key))
  if (states.every((state) => state === 'same')) return 'done'
  if (states.every((state) => state === 'none')) return 'skipped'
  return 'partial'
}

/** Lo que se comió, en palabras: "bebida, medialuna, fruta". Vacío si nada. */
export function eatenText(meal: Meal, parts: Record<string, PartLog>): string {
  return mealParts(meal)
    .filter((part) => partState(parts, part.key) !== 'none')
    .map((part) => (parts[part.key]!.state === 'similar' && parts[part.key]!.text?.trim()) || part.label)
    .map((text) => text.toLocaleLowerCase('es'))
    .join(', ')
}

/** Para el resumen: "carbohidrato: medialuna; no comí proteína (compensé con 1 huevo)". */
export function partsText(meal: Meal, parts: Record<string, PartLog> | undefined): string {
  if (!parts) return ''
  return mealParts(meal)
    .flatMap((part) => {
      const name = part.label.toLocaleLowerCase('es')
      const entry = parts[part.key]
      const state = partState(parts, part.key)
      if (state === 'same') return []
      if (state === 'similar') return [`${name}: ${entry?.text?.trim() || 'parecido'}`]
      const makeup = entry?.makeup?.done ? ` (compensé con ${entry.makeup.text.toLocaleLowerCase('es')})` : ''
      return [`no comí ${name}${makeup}`]
    })
    .join('; ')
}
