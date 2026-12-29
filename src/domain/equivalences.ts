/**
 * Equivalencias aproximadas para saber si una opción cubre toda la porción que faltó o solo una
 * parte. Son internas: la app nunca muestra estos números, y no reemplazan a la nutricionista.
 *
 * Todo se mide en unidades de su grupo: 1 de proteína ≈ 1 huevo, 1 de carbohidrato ≈ 1 tostadita,
 * 1 de fruta ≈ 50 g de fruta fresca.
 */
import type { FoodKind } from './parts'

interface Food {
  match: RegExp
  kind: FoodKind
  /** Gramos que valen 1 unidad. */
  grams: number
  /** Unidades que vale cada pieza cuando la cantidad no viene en gramos. */
  each: number
}

/** En orden: gana la primera que coincide dentro de cada término. */
const FOODS: Food[] = [
  { match: /huevo/, kind: 'protein', grams: 50, each: 1 },
  { match: /\bclara/, kind: 'protein', grams: 65, each: 0.5 },
  { match: /queso(?! (blanco )?unt)|ricota/, kind: 'protein', grams: 30, each: 1 },
  { match: /jamon|lomito|pavita|pastron/, kind: 'protein', grams: 40, each: 0.5 },
  { match: /yogur/, kind: 'protein', grams: 180, each: 1 },
  { match: /pollo|pechuga|carne|pescado|atun|cerdo|milanesa|lomo/, kind: 'protein', grams: 50, each: 6 },
  { match: /tostad|galleta|bab[yi]+ ?bi?scuit|babyscuit/, kind: 'carb', grams: 12, each: 1 },
  { match: /\bpan\b|rodaja/, kind: 'carb', grams: 12.5, each: 2 },
  { match: /avena|copos|granola|cereal/, kind: 'carb', grams: 10, each: 2 },
  { match: /pancake|budin|muffin/, kind: 'carb', grams: 20, each: 2 },
  { match: /papa\b|batata|choclo/, kind: 'carb', grams: 50, each: 3 },
  { match: /arroz|fideo|quinoa|polenta|legumbre|lenteja/, kind: 'carb', grams: 25, each: 1 },
  { match: /banana|\buvas?\b/, kind: 'fruit', grams: 33, each: 3 },
  { match: /frutas? (fresca|de estacion)|^(\d+ ?gr? de )?frutas?$|manzana|naranja|pera\b/, kind: 'fruit', grams: 50, each: 3 },
]

const plain = (text: string) =>
  text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()

const FRACTIONS: Record<string, number> = { '½': 0.5, '¼': 0.25, '¾': 0.75 }

/**
 * Deja una opción del plan en una frase corta: la primera alternativa, sin aclaraciones.
 * "Galletas de arroz (2 unidades) o tostaditas (2 unidades)" → "Galletas de arroz (2 unidades)".
 */
export function shortOption(option: string): string {
  const units = /\d+ unidad(es)?/i.exec(option)?.[0]
  const first = option
    .split(/\s*\/\/\s*/)[0]!
    .split(/\s[–—]\s/)[0]!
    // "0 % grasa": el porcentaje no es una cantidad.
    .replace(/\s*\d+\s*%(\s+grasas?)?/gi, '')
    // Se quedan solo los paréntesis que dicen cuánto.
    .replace(/\s*\(([^)]*)\)/g, (_all, inner: string) => (/^\s*\d+\s*(g|gr|ml|unidad(es)?)\b/i.test(inner) ? ` (${inner.trim()})` : ''))
    .split(/\s*\+\s*/)
    .map((term) => term.split(/\s+o\s+|,\s|\s+(?:solas?|pintad[ao]s?)\b/i)[0]!.trim())
    .filter(Boolean)
    .join(' + ')
  const text = units && !/\d/.test(first) ? `${first} (${units})` : first
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/** Unidades de cada grupo que aporta una opción ya acortada. */
export function foodUnits(option: string): Partial<Record<FoodKind, number>> {
  const totals: Partial<Record<FoodKind, number>> = {}
  for (const term of plain(option).split(/\s*\+\s*|\s+y\s+/)) {
    const food = FOODS.find((entry) => entry.match.test(term))
    if (!food) continue
    const grams = /(\d+(?:[.,]\d+)?)\s*gr?\b/.exec(term)?.[1]
    const count = /[½¼¾]|\d+/.exec(term)?.[0]
    const units = grams ? Number(grams.replace(',', '.')) / food.grams : (count ? (FRACTIONS[count] ?? Number(count)) : 1) * food.each
    totals[food.kind] = (totals[food.kind] ?? 0) + units
  }
  return totals
}
