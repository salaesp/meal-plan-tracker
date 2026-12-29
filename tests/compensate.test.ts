import { describe, expect, it } from 'vitest'
import { compensationIdeas, missingParts, setParts, toggleIdea, toggleMakeupDone } from '../src/domain/compensate'
import { foodUnits, shortOption } from '../src/domain/equivalences'
import { eatenText, mealParts, sectionKind } from '../src/domain/parts'
import { withMealIds } from '../src/domain/parsing'
import { applyStatus, copyDay, dayLog, weekSummary } from '../src/domain/tracking'
import type { AppData, Plan, Section } from '../src/domain/types'
import { fingerprint, initialData, parseData } from '../src/store/storage'

const DATE = '2026-12-29'
const list = (title: string, options: string[]): Section => ({ title, rule: '', options })

const breakfast = [
  list('Bebida', ['Té', 'Café']),
  list('Base de carbohidrato', ['4 tostaditas // 2 rodajas de pan', '40 g de avena']),
  list('Proteína', ['3 huevos (revueltos o duros) y queso untable (20 g)', '90 g de queso magro']),
  list('Fruta / Jugo', ['150 g de fruta fresca']),
]
const lunch = [list('Proteína', ['300 g de pollo']), list('Hidrato', ['150 g de arroz']), list('Vegetales', ['Ensalada'])]
const snack = [
  list('Colación', [
    '200 g de fruta fresca (manzana, pera)',
    'Galletas de arroz (2 unidades) o tostaditas (2 unidades) solas o pintadas con queso untable',
    'Tostadita integral o galleta de arroz + 30 g de queso magro',
    'Barra de cereal (baja frecuencia semanal)',
    'Huevo duro, revuelto o poché, 1 unidad',
  ]),
]
const plan: Plan = {
  id: 'p',
  name: 'Prueba',
  createdAt: DATE,
  waterLiters: 0,
  notes: [],
  meals: withMealIds([
    { name: 'Desayuno', kind: 'meal', sections: breakfast, dessert: null },
    { name: 'Almuerzo', kind: 'meal', sections: lunch, dessert: null },
    { name: 'Merienda', kind: 'meal', sections: breakfast, dessert: null },
    { name: 'Colación', kind: 'snack', sections: snack, dessert: null },
  ]),
}
const start = () => initialData(plan, DATE)
const item = (data: AppData, id = 'desayuno') => dayLog(data, DATE).items[id]
const ideas = (data: AppData) => compensationIdeas(plan, dayLog(data, DATE), 'desayuno')

describe('partes de una comida', () => {
  it('salen de las secciones del plan; las colaciones no se desglosan', () => {
    expect(mealParts(plan.meals[0]!).map((part) => [part.label, part.kind])).toEqual([
      ['Bebida', null],
      ['Carbohidrato', 'carb'],
      ['Proteína', 'protein'],
      ['Fruta', 'fruit'],
    ])
    expect(mealParts(plan.meals[3]!)).toEqual([])
    expect(sectionKind('Condimentos')).toBeNull()
  })

  it('el estado de la comida sale de las partes', () => {
    const same = { state: 'same' as const }
    const all = { bebida: same, 'base-de-carbohidrato': same, proteina: same, 'fruta-jugo': same }
    expect(item(setParts(start(), DATE, 'desayuno', all))?.status).toBe('done')
    expect(item(setParts(start(), DATE, 'desayuno', {}))?.status).toBe('skipped')
    expect(item(setParts(start(), DATE, 'desayuno', { 'fruta-jugo': same }))?.status).toBe('partial')
  })

  it('algo parecido cuenta como comido y no hay que compensarlo', () => {
    const data = setParts(start(), DATE, 'desayuno', {
      bebida: { state: 'same' },
      'base-de-carbohidrato': { state: 'similar', text: ' Medialuna ' },
      'fruta-jugo': { state: 'same' },
    })
    expect(eatenText(plan.meals[0]!, item(data)!.parts!)).toBe('bebida, medialuna, fruta')
    expect(missingParts(plan, dayLog(data, DATE)).map((entry) => entry.part.label)).toEqual(['Proteína'])
  })

  it('cambiar el estado a mano descarta el desglose; repetirlo no', () => {
    const data = setParts(start(), DATE, 'desayuno', { 'fruta-jugo': { state: 'same' } })
    expect(item(applyStatus(data, DATE, 'desayuno', 'partial'))?.parts).toBeDefined()
    expect(item(applyStatus(data, DATE, 'desayuno', 'done'))?.parts).toBeUndefined()
  })
})

describe('equivalencias', () => {
  it('acorta las opciones sin perder la cantidad', () => {
    const options = snack[0]!.options.map(shortOption)
    expect(options[0]).toBe('200 g de fruta fresca')
    expect(options[1]).toBe('Galletas de arroz (2 unidades)')
    expect(options[2]).toBe('Tostadita integral + 30 g de queso magro')
    expect(options[4]).toBe('Huevo duro (1 unidad)')
  })

  it('el queso untable no cuenta como proteína', () => {
    expect(foodUnits('Tostadita con queso untable')).toEqual({ carb: 1 })
    expect(foodUnits('3 huevos y queso untable (20 g)')).toEqual({ protein: 3 })
  })
})

describe('compensar', () => {
  const fruitOnly = () => setParts(start(), DATE, 'desayuno', { 'fruta-jugo': { state: 'same' } })

  it('propone lo que cubre las dos cosas, después cada una, y dice si alcanza', () => {
    const groups = ideas(fruitOnly())
    expect(groups.map((group) => [group.title, group.ideas.map((idea) => [idea.text, idea.meal.id, Object.values(idea.covers)])])).toEqual([
      ['Carbohidrato y proteína juntos', [['Tostadita integral + 30 g de queso magro', 'colacion', ['part', 'part']]]],
      ['Faltó carbohidrato', [
        ['Galletas de arroz (2 unidades)', 'colacion', ['part']],
        ['Sumar 4 tostaditas', 'merienda', ['all']],
      ]],
      ['Faltó proteína', [
        ['Huevo duro (1 unidad)', 'colacion', ['part']],
        ['Sumar 3 huevos y queso untable (20 g)', 'merienda', ['all']],
      ]],
    ])
  })

  it('no propone comidas ya registradas', () => {
    let data = applyStatus(fruitOnly(), DATE, 'colacion', 'done')
    data = applyStatus(applyStatus(data, DATE, 'merienda', 'done'), DATE, 'almuerzo', 'done')
    expect(ideas(data)).toEqual([])
  })

  it('una idea que cubre dos partes se elige, se marca y se suelta entera', () => {
    const joint = ideas(fruitOnly())[0]!.ideas[0]!
    const chosen = toggleIdea(fruitOnly(), DATE, 'desayuno', joint)
    const makeups = (data: AppData) => missingParts(plan, dayLog(data, DATE)).map((entry) => entry.makeup)
    expect(makeups(chosen).every((entry) => entry?.id === joint.id)).toBe(true)
    expect(makeups(toggleMakeupDone(chosen, DATE, 'desayuno', 'proteina')).every((entry) => entry?.done)).toBe(true)
    expect(makeups(toggleIdea(chosen, DATE, 'desayuno', joint))).toEqual([undefined, undefined])
    const egg = ideas(chosen)[2]!.ideas[0]!
    expect(makeups(toggleIdea(chosen, DATE, 'desayuno', egg)).map((entry) => entry?.text)).toEqual([undefined, 'Huevo duro (1 unidad)'])
  })

  it('se guarda, aparece en el resumen y no viaja al copiar el día', () => {
    const egg = ideas(fruitOnly())[2]!.ideas[0]!
    const data = toggleMakeupDone(toggleIdea(fruitOnly(), DATE, 'desayuno', egg), DATE, 'desayuno', 'proteina')
    const loaded = parseData(JSON.stringify(data))!
    expect(item(loaded)?.parts).toEqual(item(data)?.parts)
    expect(fingerprint(loaded)).toBe(fingerprint(data))
    expect(weekSummary(data, [DATE], DATE)).toContain(
      'Desayuno: parecido — no comí bebida; no comí carbohidrato; no comí proteína (compensé con huevo duro (1 unidad))',
    )
    const copied = copyDay(data, DATE, '2026-12-30').days['2026-12-30']!.items.desayuno!.parts!
    expect(copied.proteina).toEqual({ state: 'none' })
  })
})
