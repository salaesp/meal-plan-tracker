/**
 * Servidor MCP (Model Context Protocol) para leer y cargar el registro desde
 * Claude u otro cliente: comidas del plan, comidas agregadas, agua, suplementos
 * y entrenamiento.
 *
 * Transporte "Streamable HTTP" sin estado: cada POST trae un mensaje JSON-RPC y
 * la respuesta es JSON (sin SSE ni sesiones). Se entra con un token OAuth
 * (`worker/oauth.ts`, login de Google) en `Authorization: Bearer`.
 *
 * Los cambios usan las mismas funciones que la app (`src/domain/tracking.ts`),
 * que sellan la hora de cada parte del día: así la fusión con los dispositivos
 * respeta lo que se cargó desde acá.
 */
import { addDays, isISODate } from '../src/domain/dates'
import { partsText } from '../src/domain/parts'
import { localNow } from '../src/domain/reminders'
import {
  addedKey,
  addedMeals,
  addMeal,
  addSupplement,
  applyStatus,
  changeWater,
  CONTEXT_GROUPS,
  dayChecklist,
  dayScore,
  itemTitle,
  planForDate,
  removeMeal,
  removeSupplement,
  setItem,
  STATUSES,
  statusInfo,
  supplementsFor,
  toggleSupplement,
  toggleTrained,
  weekSummary,
} from '../src/domain/tracking'
import type { AppData, ItemLog, Status, Supplement } from '../src/domain/types'
import { parseData } from '../src/store/storage'
import { jsonError, type D1 } from './auth'
import { unauthorized, userForAccessToken } from './oauth'

export interface McpEnv {
  DB?: D1
  /** Zona horaria para "hoy". Por defecto, Argentina. */
  MCP_TIME_ZONE?: string
}

export const DEFAULT_TIME_ZONE = 'America/Argentina/Buenos_Aires'

/** Versiones del protocolo que entiende este servidor, de la más nueva a la más vieja. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']

const MAX_BODY_BYTES = 64 * 1024
/** Días como máximo en un listado o resumen. */
const MAX_RANGE_DAYS = 92
/** Intentos de guardado si otro dispositivo escribió en el medio. */
const WRITE_ATTEMPTS = 3

const noStore = { 'cache-control': 'no-store' }

const INSTRUCTIONS =
  'Registro diario del plan nutricional de la persona: comidas del plan (con su estado), comidas agregadas ' +
  'fuera del plan, agua, suplementos y entrenamiento. Las fechas son YYYY-MM-DD; sin fecha se usa hoy (hora de ' +
  'Argentina). Antes de marcar una comida, leé el día con get_day: da la clave de cada comida y los suplementos ' +
  'de ese día. Estados: done = como el plan, partial = parecido, failed = comí otra cosa, skipped = no la comí.'

/* ---------- Errores y argumentos ---------- */

/** Error que se le muestra al modelo tal cual (la llamada sale con `isError`). */
export class ToolError extends Error {}

type Args = Record<string, unknown>

const normalize = (text: string) =>
  text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .trim()

function optionalString(args: Args, name: string, max: number): string | undefined {
  const value = args[name]
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw new ToolError(`"${name}" tiene que ser texto.`)
  if (value.length > max) throw new ToolError(`"${name}" admite como mucho ${max} caracteres.`)
  return value
}

function requiredString(args: Args, name: string, max: number): string {
  const value = optionalString(args, name, max)?.trim()
  if (!value) throw new ToolError(`Falta "${name}".`)
  return value
}

function integer(args: Args, name: string, min: number, max: number): number {
  const value = args[name]
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new ToolError(`"${name}" tiene que ser un entero entre ${min} y ${max}.`)
  }
  return value
}

function boolean(args: Args, name: string): boolean {
  const value = args[name]
  if (typeof value !== 'boolean') throw new ToolError(`"${name}" tiene que ser true o false.`)
  return value
}

function time(args: Args, name: string): string | undefined {
  const value = optionalString(args, name, 5)
  if (value === undefined || value === '') return undefined
  const match = /^(\d{2}):(\d{2})$/.exec(value)
  if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) throw new ToolError(`"${name}" tiene que ser HH:MM.`)
  return value
}

/** Fecha del argumento o hoy. Para cargar, no se aceptan días futuros. */
function date(args: Args, today: string, name = 'date', { future = false } = {}): string {
  const value = args[name]
  if (value === undefined || value === null || value === '') return today
  if (!isISODate(value)) throw new ToolError(`"${name}" tiene que ser una fecha YYYY-MM-DD.`)
  if (!future && value > today) throw new ToolError(`No se puede cargar un día futuro (${value}); hoy es ${today}.`)
  return value
}

function range(args: Args, today: string): string[] {
  const from = date(args, today, 'from', { future: true })
  const to = date(args, today, 'to', { future: true })
  if (from > to) throw new ToolError('"from" tiene que ser anterior o igual a "to".')
  const dates = [from]
  while (dates.at(-1)! < to) {
    if (dates.length >= MAX_RANGE_DAYS) throw new ToolError(`El rango admite como mucho ${MAX_RANGE_DAYS} días.`)
    dates.push(addDays(dates.at(-1)!, 1))
  }
  return dates
}

const STATUS_VALUES = STATUSES.map((entry) => entry.value)

function status(args: Args, name: string, { allowClear }: { allowClear: boolean }): Status | 'clear' | undefined {
  const value = args[name]
  if (value === undefined || value === null) return undefined
  if (allowClear && value === 'clear') return 'clear'
  if (!STATUS_VALUES.includes(value as Status)) {
    throw new ToolError(`"${name}" tiene que ser ${[...STATUS_VALUES, ...(allowClear ? ['clear'] : [])].join(', ')}.`)
  }
  return value as Status
}

/** Chips de contexto: `{ hunger: "Mucha" }`. Un valor vacío o null lo borra. */
function context(args: Args, current: Record<string, string> | undefined): Record<string, string> | undefined {
  const value = args.context
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw new ToolError('"context" tiene que ser un objeto.')
  const next = { ...current }
  for (const [group, option] of Object.entries(value as Record<string, unknown>)) {
    const spec = CONTEXT_GROUPS.find((entry) => entry.id === group)
    if (!spec) throw new ToolError(`Contexto desconocido "${group}". Opciones: ${CONTEXT_GROUPS.map((entry) => entry.id).join(', ')}.`)
    if (option === null || option === '') {
      delete next[group]
      continue
    }
    const match = spec.options.find((entry) => typeof option === 'string' && normalize(entry) === normalize(option))
    if (!match) throw new ToolError(`"${group}" admite: ${spec.options.join(', ')}.`)
    next[group] = match
  }
  return next
}

/* ---------- Lectura ---------- */

const ratio = (value: number | null) => (value === null ? null : Math.round(value * 100) / 100)

/** Comida del día (del plan o agregada) por clave o por nombre. */
function findItem(data: AppData, day: string, meal: string) {
  const plan = planForDate(data, day)
  const items = dayChecklist(data, day)
  const exact = items.find((item) => item.key === meal)
  if (exact) return exact
  const wanted = normalize(meal)
  const byName = items.filter((item) => normalize(item.label) === wanted || normalize(itemTitle(plan, item)) === wanted)
  if (byName.length === 1) return byName[0]!
  const options = items.map((item) => `${item.key} (${itemTitle(plan, item)})`).join(', ')
  throw new ToolError(
    byName.length
      ? `"${meal}" coincide con más de una comida; usá la clave. Comidas del ${day}: ${options}.`
      : `No hay una comida "${meal}" el ${day}. Comidas de ese día: ${options || 'ninguna'}.`,
  )
}

function findSupplement(list: Supplement[], value: string, day: string): Supplement {
  const wanted = normalize(value)
  const match = list.find((entry) => entry.id === value) ?? list.find((entry) => normalize(entry.name) === wanted)
  if (match) return match
  const names = list.map((entry) => `${entry.id} (${entry.name})`).join(', ')
  throw new ToolError(`No hay un suplemento "${value}" el ${day}. Suplementos de ese día: ${names || 'ninguno'}.`)
}

export function dayView(data: AppData, day: string) {
  const plan = planForDate(data, day)
  const log = data.days[day]
  const items = log?.items ?? {}
  const added = addedMeals(log)
  const mealTimes = data.settings?.mealTimes ?? {}
  const score = dayScore(data, day)
  const taken = new Set(log?.supplements ?? [])
  return {
    date: day,
    plan: { id: plan.id, name: plan.name },
    meals: dayChecklist(data, day).map((item) => {
      const entry: ItemLog = items[item.key] ?? {}
      const extra = added.find((meal) => addedKey(meal.id) === item.key)
      const kind = extra
        ? 'agregada'
        : item.isDessert
          ? 'postre'
          : plan.meals.find((meal) => meal.id === item.mealId)?.kind === 'snack'
            ? 'colación'
            : 'comida'
      const meal = extra || item.isDessert ? undefined : plan.meals.find((candidate) => candidate.id === item.mealId)
      const detail = meal ? partsText(meal, entry.parts) : ''
      const at = extra ? extra.time : item.isDessert ? undefined : mealTimes[item.mealId]
      return {
        key: item.key,
        name: itemTitle(plan, item),
        kind,
        ...(at ? { time: at } : {}),
        status: entry.status ?? null,
        ...(entry.status ? { statusLabel: statusInfo(entry.status).label } : {}),
        ...(detail ? { detail } : {}),
        ...(entry.note ? { note: entry.note } : {}),
        ...(entry.context && Object.keys(entry.context).length ? { context: entry.context } : {}),
        ...(entry.combined ? { combined: true } : {}),
      }
    }),
    score: { logged: score.logged, total: score.total, ratio: ratio(score.ratio) },
    water: { ml: log?.waterMl ?? 0, goalMl: Math.round(plan.waterLiters * 1000) },
    supplements: supplementsFor(data, day).map((entry) => ({ id: entry.id, name: entry.name, taken: taken.has(entry.id) })),
    trained: Boolean(log?.trained),
    ...(log?.extras.length ? { extras: log.extras } : {}),
  }
}

function planView(data: AppData, day: string) {
  const plan = planForDate(data, day)
  const sections = (list: { title: string; rule: string; quantity?: string; options: string[] }[]) =>
    list.map(({ title, rule, quantity, options }) => ({ title, ...(rule ? { rule } : {}), ...(quantity ? { quantity } : {}), options }))
  return {
    id: plan.id,
    name: plan.name,
    waterLiters: plan.waterLiters,
    meals: plan.meals.map((meal) => ({
      id: meal.id,
      name: meal.name,
      kind: meal.kind === 'snack' ? 'colación' : 'comida',
      ...(data.settings?.mealTimes?.[meal.id] ? { time: data.settings.mealTimes[meal.id] } : {}),
      sections: sections(meal.sections),
      ...(meal.dessert ? { dessert: sections(meal.dessert) } : {}),
    })),
    ...(plan.notes.length ? { notes: sections(plan.notes) } : {}),
  }
}

function dayRow(data: AppData, day: string) {
  const view = dayView(data, day)
  const supplements = view.supplements
  return {
    date: day,
    logged: view.score.logged,
    total: view.score.total,
    ratio: view.score.ratio,
    waterMl: view.water.ml,
    waterGoalMl: view.water.goalMl,
    supplementsTaken: supplements.filter((entry) => entry.taken).length,
    supplementsTotal: supplements.length,
    trained: view.trained,
  }
}

/* ---------- Herramientas ---------- */

interface Context {
  data: AppData
  today: string
  newId: () => string
}

interface ToolSpec {
  name: string
  title: string
  description: string
  inputSchema: Record<string, unknown>
  /** Las de escritura devuelven el registro nuevo (o el mismo si no cambió nada). */
  write: boolean
  run(args: Args, context: Context): { data?: AppData; result: unknown }
}

const DATE_PROP = { type: 'string', format: 'date', description: 'YYYY-MM-DD. Sin valor, hoy.' }
const STATUS_PROP = {
  type: 'string',
  enum: STATUS_VALUES,
  description: 'done = como el plan, partial = parecido, failed = comí otra cosa, skipped = no la comí.',
}
const CONTEXT_PROP = {
  type: 'object',
  description: 'Chips opcionales. Un valor vacío lo borra.',
  properties: Object.fromEntries(
    CONTEXT_GROUPS.map((group) => [group.id, { type: 'string', enum: [...group.options, ''], description: group.label }]),
  ),
  additionalProperties: false,
}

const schema = (properties: Record<string, unknown>, required: string[] = []) => ({
  type: 'object',
  properties,
  ...(required.length ? { required } : {}),
  additionalProperties: false,
})

export const TOOLS: ToolSpec[] = [
  {
    name: 'get_day',
    title: 'Ver un día',
    description:
      'Un día del registro: plan vigente, cada comida (del plan y agregadas) con su clave, estado, nota y contexto, ' +
      'agua (ml y objetivo), suplementos del día (tomados o no) y entrenamiento.',
    inputSchema: schema({ date: DATE_PROP }),
    write: false,
    run: (args, { data, today }) => ({ result: dayView(data, date(args, today, 'date', { future: true })) }),
  },
  {
    name: 'list_days',
    title: 'Listar días',
    description: `Resumen por día de un rango (como mucho ${MAX_RANGE_DAYS} días): comidas registradas sobre el total, cumplimiento (0 a 1), agua, suplementos tomados y entrenamiento.`,
    inputSchema: schema({ from: DATE_PROP, to: DATE_PROP }, ['from', 'to']),
    write: false,
    run: (args, { data, today }) => ({ result: { days: range(args, today).map((day) => dayRow(data, day)) } }),
  },
  {
    name: 'get_summary',
    title: 'Resumen para la nutricionista',
    description:
      'El mismo texto que la app arma para compartir con la nutricionista, para un rango de fechas: cumplimiento, ' +
      'por comida, agua y el detalle de cada día. Solo cuenta hasta hoy.',
    inputSchema: schema({ from: DATE_PROP, to: DATE_PROP }, ['from', 'to']),
    write: false,
    run: (args, { data, today }) => ({ result: weekSummary(data, range(args, today), today) }),
  },
  {
    name: 'get_plan',
    title: 'Ver el plan',
    description: 'El plan nutricional vigente en una fecha: comidas con sus secciones y opciones, postres, agua y notas.',
    inputSchema: schema({ date: DATE_PROP }),
    write: false,
    run: (args, { data, today }) => ({ result: planView(data, date(args, today, 'date', { future: true })) }),
  },
  {
    name: 'set_meal_status',
    title: 'Marcar una comida',
    description:
      'Marca una comida del día (del plan, su postre o una agregada) por clave (de get_day) o por nombre. ' +
      'Acepta estado, nota y contexto; lo que no se manda queda como estaba. status "clear" borra la marca. ' +
      'Las colaciones combinadas se marcan juntas, como en la app.',
    inputSchema: schema(
      {
        date: DATE_PROP,
        meal: { type: 'string', description: 'Clave (ej. "almuerzo", "almuerzo:dessert", "added:<id>") o nombre.' },
        status: { ...STATUS_PROP, enum: [...STATUS_VALUES, 'clear'] },
        note: { type: 'string', maxLength: 500, description: 'Nota. Vacía la borra.' },
        context: CONTEXT_PROP,
      },
      ['meal'],
    ),
    write: true,
    run: (args, { data, today }) => {
      const day = date(args, today)
      const item = findItem(data, day, requiredString(args, 'meal', 100))
      const nextStatus = status(args, 'status', { allowClear: true })
      const note = optionalString(args, 'note', 500)
      const current = data.days[day]?.items[item.key]
      const nextContext = context(args, current?.context)
      if (nextStatus === undefined && note === undefined && nextContext === undefined) {
        throw new ToolError('Mandá al menos status, note o context.')
      }
      let next = data
      if (nextStatus !== undefined) next = applyStatus(next, day, item.key, nextStatus === 'clear' ? undefined : nextStatus)
      const patch: ItemLog = {}
      if (note !== undefined) patch.note = note.trim() || undefined
      if (nextContext !== undefined) patch.context = Object.keys(nextContext).length ? nextContext : undefined
      if (Object.keys(patch).length) next = setItem(next, day, item.key, patch)
      return { data: next, result: dayView(next, day).meals.find((meal) => meal.key === item.key) }
    },
  },
  {
    name: 'add_meal',
    title: 'Agregar una comida fuera del plan',
    description:
      'Agrega al día una comida que no estaba en el plan (ej. "Pizza con amigos"), con su estado. Cuenta en el cumplimiento. ' +
      'Para algo comido en lugar de una comida del plan, usá set_meal_status con "failed" y una nota.',
    inputSchema: schema(
      {
        date: DATE_PROP,
        name: { type: 'string', maxLength: 60 },
        status: STATUS_PROP,
        time: { type: 'string', description: 'HH:MM, opcional.' },
        note: { type: 'string', maxLength: 500 },
      },
      ['name', 'status'],
    ),
    write: true,
    run: (args, { data, today, newId }) => {
      const day = date(args, today)
      const name = requiredString(args, 'name', 60)
      const mealStatus = status(args, 'status', { allowClear: false }) as Status | undefined
      if (!mealStatus) throw new ToolError('Falta "status".')
      const at = time(args, 'time')
      const note = optionalString(args, 'note', 500)?.trim()
      const id = newId()
      let next = addMeal(data, day, id, { name, time: at, status: mealStatus })
      if (note) next = setItem(next, day, addedKey(id), { note })
      return { data: next, result: dayView(next, day).meals.find((meal) => meal.key === addedKey(id)) }
    },
  },
  {
    name: 'remove_added_meal',
    title: 'Quitar una comida agregada',
    description: 'Quita del día una comida agregada fuera del plan (con su estado y nota), por clave, id o nombre.',
    inputSchema: schema({ date: DATE_PROP, meal: { type: 'string', description: 'Clave "added:<id>", id o nombre.' } }, ['meal']),
    write: true,
    run: (args, { data, today }) => {
      const day = date(args, today)
      const value = requiredString(args, 'meal', 100)
      const list = addedMeals(data.days[day])
      const wanted = normalize(value)
      const match =
        list.find((meal) => meal.id === value || addedKey(meal.id) === value) ??
        list.find((meal) => normalize(meal.name) === wanted)
      if (!match) {
        throw new ToolError(`No hay una comida agregada "${value}" el ${day}. Agregadas: ${list.map((meal) => meal.name).join(', ') || 'ninguna'}.`)
      }
      const next = removeMeal(data, day, match.id)
      return { data: next, result: { removed: match.name, date: day } }
    },
  },
  {
    name: 'add_water',
    title: 'Sumar agua',
    description: 'Suma (o resta, con negativo) mililitros de agua al día. Un vaso es ~250 ml. Devuelve el total.',
    inputSchema: schema({ date: DATE_PROP, ml: { type: 'integer', minimum: -5000, maximum: 5000 } }, ['ml']),
    write: true,
    run: (args, { data, today }) => {
      const day = date(args, today)
      const next = changeWater(data, day, integer(args, 'ml', -5000, 5000))
      return { data: next, result: dayView(next, day).water }
    },
  },
  {
    name: 'set_water',
    title: 'Fijar el agua del día',
    description: 'Fija el total de agua del día en mililitros (reemplaza lo cargado).',
    inputSchema: schema({ date: DATE_PROP, ml: { type: 'integer', minimum: 0, maximum: 10000 } }, ['ml']),
    write: true,
    run: (args, { data, today }) => {
      const day = date(args, today)
      const ml = integer(args, 'ml', 0, 10000)
      const current = data.days[day]?.waterMl ?? 0
      const next = ml === current ? data : changeWater(data, day, ml - current)
      return { data: next, result: dayView(next, day).water }
    },
  },
  {
    name: 'set_supplement_taken',
    title: 'Marcar un suplemento',
    description: 'Marca si se tomó (o no) un suplemento ese día, por id o nombre (los del día están en get_day).',
    inputSchema: schema(
      { date: DATE_PROP, supplement: { type: 'string', description: 'Id o nombre.' }, taken: { type: 'boolean' } },
      ['supplement', 'taken'],
    ),
    write: true,
    run: (args, { data, today }) => {
      const day = date(args, today)
      const target = findSupplement(supplementsFor(data, day), requiredString(args, 'supplement', 100), day)
      const taken = boolean(args, 'taken')
      const isTaken = (data.days[day]?.supplements ?? []).includes(target.id)
      const next = isTaken === taken ? data : toggleSupplement(data, day, target.id)
      return { data: next, result: { date: day, id: target.id, name: target.name, taken } }
    },
  },
  {
    name: 'add_supplement',
    title: 'Agregar un suplemento',
    description:
      'Suma un suplemento que se toma todos los días, desde una fecha (por defecto hoy) en adelante. ' +
      'No lo marca como tomado: para eso, set_supplement_taken.',
    inputSchema: schema({ name: { type: 'string', maxLength: 60 }, since: DATE_PROP }, ['name']),
    write: true,
    run: (args, { data, today, newId }) => {
      const since = date(args, today, 'since', { future: true })
      const name = requiredString(args, 'name', 60)
      const existing = supplementsFor(data, since).find((entry) => normalize(entry.name) === normalize(name))
      if (existing) return { result: { alreadyExists: true, id: existing.id, name: existing.name, since: existing.since } }
      const id = newId()
      const next = addSupplement(data, since, id, name)
      return { data: next, result: { id, name, since } }
    },
  },
  {
    name: 'remove_supplement',
    title: 'Dejar un suplemento',
    description:
      'Deja de mostrar un suplemento desde una fecha (por defecto hoy). Los días anteriores lo conservan con lo que se marcó.',
    inputSchema: schema({ supplement: { type: 'string', description: 'Id o nombre.' }, from: DATE_PROP }, ['supplement']),
    write: true,
    run: (args, { data, today }) => {
      const from = date(args, today, 'from', { future: true })
      const target = findSupplement(supplementsFor(data, from), requiredString(args, 'supplement', 100), from)
      const next = removeSupplement(data, from, target.id)
      return { data: next, result: { removed: target.name, from } }
    },
  },
  {
    name: 'set_trained',
    title: 'Marcar entrenamiento',
    description: 'Marca si entrenó ese día.',
    inputSchema: schema({ date: DATE_PROP, trained: { type: 'boolean' } }, ['trained']),
    write: true,
    run: (args, { data, today }) => {
      const day = date(args, today)
      const trained = boolean(args, 'trained')
      const next = Boolean(data.days[day]?.trained) === trained ? data : toggleTrained(data, day)
      return { data: next, result: { date: day, trained } }
    },
  },
]

/* ---------- Ejecución ---------- */

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`

export function todayIn(env: McpEnv, now = Date.now()): string {
  return localNow(env.MCP_TIME_ZONE || DEFAULT_TIME_ZONE, now).date
}

const NO_DATA = 'Todavía no hay datos en la cuenta: abrí la app con sesión iniciada una vez para que se guarden.'

/**
 * Corre una herramienta sobre el registro guardado. Las de escritura releen y
 * reintentan si otro dispositivo guardó entre la lectura y la escritura.
 */
export async function callTool(db: D1, userId: string, tool: ToolSpec, args: Args, today: string): Promise<unknown> {
  for (let attempt = 0; attempt < WRITE_ATTEMPTS; attempt += 1) {
    const row = (await db.prepare('select data, updated_at from user_data where user_id = ?').bind(userId).first()) as
      | { data: string; updated_at: number }
      | null
    const data = row ? parseData(row.data) : null
    if (!row || !data) throw new ToolError(NO_DATA)
    const { data: next, result } = tool.run(args, { data, today, newId })
    if (!tool.write || !next || next === data) return result
    const updatedAt = Math.max(Date.now(), row.updated_at + 1)
    const outcome = (await db
      .prepare('update user_data set data = ?, updated_at = ? where user_id = ? and updated_at = ?')
      .bind(JSON.stringify({ ...next, updatedAt }), updatedAt, userId, row.updated_at)
      .run()) as { meta?: { changes?: number } }
    if ((outcome.meta?.changes ?? 0) > 0) return result
  }
  throw new ToolError('Otro dispositivo estaba guardando al mismo tiempo. Probá de nuevo.')
}

interface RpcRequest {
  jsonrpc?: unknown
  id?: unknown
  method?: unknown
  params?: unknown
}

const rpcResult = (id: unknown, result: unknown) => Response.json({ jsonrpc: '2.0', id, result }, { headers: noStore })
const rpcError = (id: unknown, code: number, message: string, status = 200) =>
  Response.json({ jsonrpc: '2.0', id: id ?? null, error: { code, message } }, { status, headers: noStore })

const toolText = (value: unknown) => (typeof value === 'string' ? value : JSON.stringify(value, null, 2))

/** Un mensaje JSON-RPC ya autenticado. */
export async function handleMcpMessage(request: Request, env: McpEnv, userId: string): Promise<Response> {
  if (!env.DB) return jsonError(500, 'Falta la base de datos.')
  const text = await request.text()
  if (text.length > MAX_BODY_BYTES) return rpcError(null, -32600, 'Mensaje demasiado grande.', 413)
  let message: RpcRequest
  try {
    message = JSON.parse(text) as RpcRequest
  } catch {
    return rpcError(null, -32700, 'JSON inválido.', 400)
  }
  if (!message || typeof message !== 'object' || Array.isArray(message) || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return rpcError(null, -32600, 'Pedido JSON-RPC inválido.', 400)
  }
  // Notificaciones (sin id): no llevan respuesta.
  if (message.id === undefined || message.id === null) return new Response(null, { status: 202 })

  const { id, method } = message
  const params = (message.params && typeof message.params === 'object' ? message.params : {}) as Record<string, unknown>

  if (method === 'initialize') {
    const asked = params.protocolVersion
    const protocolVersion = PROTOCOL_VERSIONS.includes(asked as string) ? (asked as string) : PROTOCOL_VERSIONS[0]
    return rpcResult(id, {
      protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'meal-plan-tracker', title: 'Mi plan de comidas', version: '1.0.0' },
      instructions: INSTRUCTIONS,
    })
  }
  if (method === 'ping') return rpcResult(id, {})
  if (method === 'tools/list') {
    return rpcResult(id, {
      tools: TOOLS.map(({ name, title, description, inputSchema, write }) => ({
        name,
        title,
        description,
        inputSchema,
        annotations: { readOnlyHint: !write, destructiveHint: false, openWorldHint: false },
      })),
    })
  }
  if (method === 'tools/call') {
    const tool = TOOLS.find((entry) => entry.name === params.name)
    if (!tool) return rpcError(id, -32602, `Herramienta desconocida: ${String(params.name)}.`)
    const args = (params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments)
      ? params.arguments
      : {}) as Args
    try {
      const result = await callTool(env.DB, userId, tool, args, todayIn(env))
      return rpcResult(id, { content: [{ type: 'text', text: toolText(result) }], isError: false })
    } catch (error) {
      if (!(error instanceof ToolError)) {
        console.error('mcp', tool.name, error)
        return rpcResult(id, { content: [{ type: 'text', text: 'Error interno al guardar o leer.' }], isError: true })
      }
      return rpcResult(id, { content: [{ type: 'text', text: error.message }], isError: true })
    }
  }
  return rpcError(id, -32601, `Método no soportado: ${method}.`)
}

/** POST /api/mcp. Sin token válido (con cualquier método), 401 con la metadata para que el cliente arranque el OAuth. */
export async function handleMcp(request: Request, env: McpEnv): Promise<Response> {
  if (!env.DB) return jsonError(500, 'Falta la base de datos.')
  // Protección contra DNS rebinding: los clientes MCP no mandan Origin, un navegador de otro sitio sí.
  const origin = request.headers.get('origin')
  if (origin && origin !== new URL(request.url).origin) return jsonError(403, 'Origen no permitido.')
  // El token va antes que el método: Gemini CLI busca con HEAD el 401 que dice dónde autenticarse.
  const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')?.[1]
  const userId = token ? await userForAccessToken(env.DB, token) : null
  if (!userId) return unauthorized(request)
  // Sin estado: no hay flujo SSE ni sesión que abrir o cerrar.
  if (request.method !== 'POST') {
    return new Response(null, { status: 405, headers: { allow: 'POST', ...noStore } })
  }
  return handleMcpMessage(request, env, userId)
}
