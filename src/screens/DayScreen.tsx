import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  announceDayChange,
  useCloseOnBack,
  useDayEnter,
  useLongPress,
  useSheetDismiss,
  useSwipe,
  vibrate,
  type DayDirection,
  type Notify,
} from '../components/common'
import { QuickMenu } from '../components/QuickMenu'
import { Icon } from '../components/icons'
import { addDays, formatDay, longWeekday, monthName, parseISODate } from '../domain/dates'
import { mealSummary, sectionHint } from '../domain/parsing'
import {
  focusMeal,
  formatTime,
  isLogged,
  LEAD_HOURS,
  nextMeal,
  orderedMains,
  pendingMeals,
  type MealTimes,
} from '../domain/schedule'
import {
  addedKey,
  addedMeals,
  addSupplement,
  applyStatus,
  changeWater,
  copyableDays,
  copyDay,
  dayChecklist,
  dayLog,
  dayScore,
  dessertKey,
  dismissMissedDay,
  hasLogged,
  missedDay,
  planForDate,
  removeMeal,
  removeSupplement,
  restoreDay,
  STATUSES,
  statusInfo,
  supplementsFor,
  toggleSupplement,
  toggleTrained,
  WATER_STEP_ML,
} from '../domain/tracking'
import { trainingGoal, weekTraining } from '../domain/summary'
import type { AppData, DayLog, Meal, Plan, Status } from '../domain/types'
import type { Update } from '../store/useAppData'
import { AddedMealSheet } from './AddedMealSheet'
import { MealSheet } from './MealSheet'

interface Props {
  data: AppData
  update: Update
  date: string
  today: string
  /** Comida con la hoja de detalle abierta (ruta #/comida/fecha/id). */
  openMealId?: string
  notify: Notify
}

/** Leyenda de los cuatro estados: se muestra hasta marcar algo o cerrarla una vez. */
const HINT_KEY = 'hint:estados'
const readFlag = (key: string) => {
  try {
    return window.localStorage.getItem(key) === '1'
  } catch {
    return false
  }
}
const writeFlag = (key: string) => {
  try {
    window.localStorage.setItem(key, '1')
  } catch {
    // Sin almacenamiento el aviso vuelve a aparecer: no hace falta más.
  }
}

/** Si la hoja se abrió desde el día, cerrar vuelve atrás en el historial (igual que el botón atrás). */
let openedFromDay = false

const currentHour = () => {
  const now = new Date()
  return now.getHours() + now.getMinutes() / 60
}

export function DayScreen({ data, update, date, today, openMealId, notify }: Props) {
  const isToday = date === today
  const plan = planForDate(data, date)
  const log = dayLog(data, date)
  const score = dayScore(data, date)
  const times = data.settings?.mealTimes
  const [hour] = useState(currentHour)
  // La comida de ahora se recalcula con cada marca: al registrarla, el resaltado pasa a la siguiente.
  const focus = isToday ? focusMeal(plan, log, hour, times) : null
  const currentId = focus?.kind === 'meal' ? focus.id : null
  const pending = isToday ? pendingMeals(plan, log, hour, times).filter((meal) => meal.id !== currentId) : []
  const missed = isToday ? missedDay(data, date) : null

  const open = (mealId: string) => {
    openedFromDay = true
    window.location.hash = `#/comida/${date}/${mealId}`
  }
  const close = () => {
    if (openedFromDay) {
      openedFromDay = false
      window.history.back()
    } else {
      window.location.replace(`#/dia/${date}`)
    }
  }

  const [quick, setQuick] = useState<{ meal: Meal; anchor: DOMRect } | null>(null)
  const [copying, setCopying] = useState(false)
  const [menu, setMenu] = useState<DOMRect | null>(null)
  /** Hoja de comida agregada: `new` para una nueva, o el id de la que se edita. */
  const [adding, setAdding] = useState<string | null>(null)
  const [editingSupplements, setEditingSupplements] = useState(false)
  const goTo = (direction: DayDirection) => {
    const target = addDays(date, direction === 'next' ? 1 : -1)
    announceDayChange(target, direction)
    window.location.hash = `#/dia/${target}`
  }
  const swipe = useSwipe<HTMLDivElement>({
    left: date < today ? () => goTo('next') : undefined,
    right: () => goTo('previous'),
    enabled: !openMealId && !copying && !quick && !menu && !adding && !editingSupplements,
  })
  const enter = useDayEnter(date)

  const copyFrom = (from: string) => {
    const before = data.days[date]
    update((current) => copyDay(current, from, date))
    setCopying(false)
    notify({
      text: `Copiaste ${formatDay(from)}`,
      action: { label: 'Deshacer', run: () => update((current) => restoreDay(current, date, before)) },
    })
  }

  const removeAdded = (id: string) => {
    const before = data.days[date]
    const name = addedMeals(log).find((meal) => meal.id === id)?.name ?? 'la comida'
    setAdding(null)
    update((current) => removeMeal(current, date, id))
    notify({
      text: `Quitaste ${name.toLowerCase()}`,
      action: { label: 'Deshacer', run: () => update((current) => restoreDay(current, date, before)) },
    })
  }

  const mark = (key: string, status: Status) => {
    if (showHint) dismissHint()
    const before = log.items[key]?.status
    const after = before === status ? undefined : status
    update((current) => applyStatus(current, date, key, after))
    const mealId = key.replace(/:dessert$/, '')
    const meal = plan.meals.find((entry) => entry.id === mealId)
    const name = key.endsWith(':dessert') ? `postre de ${meal?.name.toLowerCase()}` : (meal?.name ?? '')
    if (!after) {
      notify({
        text: `Desmarcaste ${name}`,
        action: { label: 'Deshacer', run: () => update((current) => applyStatus(current, date, key, before)) },
      })
    } else if (key === mealId && after === 'failed') {
      const next = nextMeal(plan, log, mealId, times)
      notify({
        text: next ? 'Retomá en la próxima comida.' : 'Mañana retomás el plan.',
        action: next ? { label: `Ver ${next.name.toLowerCase()}`, run: () => open(next.id) } : undefined,
      })
    }
  }

  const [showHint, setShowHint] = useState(() => !readFlag(HINT_KEY))
  function dismissHint() {
    setShowHint(false)
    writeFlag(HINT_KEY)
  }

  const mains = orderedMains(plan, times)
  const line = dayLine(plan, times)
  /** Comida tocada en la línea del día: pasa a la tarjeta grande hasta marcarla. */
  const [picked, setPicked] = useState<string | null>(null)
  useEffect(() => setPicked(null), [date])
  const firstOpen = line.find((entry) => !isLogged(log, entry.meal))?.meal ?? null
  const hero = line.find((entry) => entry.meal.id === picked)?.meal ?? (isToday ? focus : firstOpen)
  const heroKicker = (meal: Meal) => {
    const status = log.items[meal.id]?.status
    if (isToday && meal.id === focus?.id && !status) return nowKicker(meal, mains, hour)
    const timed = mains.find((entry) => entry.meal.id === meal.id)
    const when = timed ? formatTime(timed.hour) : 'Colación'
    if (!status) return when
    const missingDessert = meal.dessert && !log.items[dessertKey(meal.id)]?.status
    return `${when} · ${statusInfo(status).label}${missingDessert ? ' · Falta el postre' : ''}`
  }
  /** Cierra el menú y, cuando el historial volvió a su lugar, navega (si no, el `back` del menú deshace la navegación). */
  const closeMenuThen = (go: () => void) => {
    window.addEventListener('popstate', go, { once: true })
    setMenu(null)
  }

  return (
    <div className="day-screen">
      {/* Lo que se desliza con el gesto. Las hojas y el menú quedan afuera: un transform rompería su position: fixed. */}
      <div
        ref={swipe.ref}
        {...swipe.handlers}
        className={`day-slide ${enter.className}`}
        onAnimationEnd={enter.onAnimationEnd}
      >
        <header className="day-head">
          <h1 className="day-title">
            {isToday ? 'Hoy' : relativeDay(date, today)}
            <small>{`${longWeekday(date)} ${parseISODate(date).getDate()} de ${monthName(date).toLowerCase()}`}</small>
          </h1>
          <div className="day-head-actions">
            <button type="button" className="round-button small" aria-label="Día anterior" onClick={() => goTo('previous')}>
              <Icon name="left" size={20} />
            </button>
            <button
              type="button"
              className="round-button small"
              aria-label="Día siguiente"
              disabled={!(date < today)}
              onClick={() => goTo('next')}
            >
              <Icon name="right" size={20} />
            </button>
            <button
              type="button"
              className="round-button small"
              aria-label="Más opciones del día"
              aria-haspopup="menu"
              aria-expanded={Boolean(menu)}
              onClick={(event) => setMenu(event.currentTarget.getBoundingClientRect())}
            >
              <Icon name="more" size={20} />
            </button>
          </div>
        </header>

        {missed && pending.length === 0 && (
          <div className="banner has-close">
            <span>
              Ayer {missed.missing === 1 ? 'quedó 1 comida' : `quedaron ${missed.missing} comidas`} sin registrar.
            </span>
            <a className="chip" href={`#/dia/${missed.date}`} onClick={() => announceDayChange(missed.date, 'previous')}>
              Completar
            </a>
            <button
              type="button"
              className="banner-close"
              aria-label="Cerrar aviso"
              onClick={() => update((current) => dismissMissedDay(current, missed.date))}
            >
              <Icon name="close" size={18} />
            </button>
          </div>
        )}

        <DayRing log={log} keys={dayChecklist(data, date).map((item) => item.key)} />

        {hero && (
          <NowCard
            key={hero.id}
            meal={hero}
            kicker={heroKicker(hero)}
            status={log.items[hero.id]?.status}
            dessert={hero.dessert ? (log.items[dessertKey(hero.id)]?.status ?? null) : undefined}
            onOpen={() => open(hero.id)}
            onMark={(key, status) => {
              mark(key, status)
              // Si todavía falta el postre (o la comida), la tarjeta queda en esta comida.
              const other = key === hero.id ? (hero.dessert ? dessertKey(hero.id) : null) : hero.id
              if (!other || log.items[other]?.status) setPicked(null)
              else setPicked(hero.id)
            }}
          />
        )}
        {!hero && isToday && score.logged > 0 && (
          <section className="now-card is-complete" aria-label="Día completo">
            <p className="now-kicker">Listo</p>
            <h2 className="now-name">¡Día completo!</h2>
            <p className="now-summary">Registraste todas las comidas de hoy.</p>
          </section>
        )}

        <h2 className="sr-only">Comidas del día</h2>
        <ol className="day-line">
          {line.map(({ meal, hour: mealHour }) => (
            <li key={meal.id}>
              <LineNode
                name={meal.name}
                time={pending.some((entry) => entry.id === meal.id) ? 'Te quedó' : mealHour === null ? 'libre' : formatTime(mealHour)}
                late={pending.some((entry) => entry.id === meal.id)}
                status={log.items[meal.id]?.status}
                dessert={meal.dessert ? (log.items[dessertKey(meal.id)]?.status ?? null) : undefined}
                selected={meal.id === hero?.id}
                onPick={() => setPicked(meal.id)}
                onLong={(anchor) => setQuick({ meal, anchor })}
              />
            </li>
          ))}
          {addedMeals(log).map((meal) => (
            <li key={meal.id}>
              <LineNode
                name={meal.name}
                time={meal.time || 'extra'}
                status={log.items[addedKey(meal.id)]?.status}
                onPick={() => setAdding(meal.id)}
              />
            </li>
          ))}
        </ol>

        <h2 className="sr-only">Agua, entrenamiento y suplementos</h2>
        {plan.waterLiters > 0 && <WaterTile date={date} log={log} liters={plan.waterLiters} update={update} />}
        <div className="habit-row">
          <TrainingTile data={data} date={date} log={log} update={update} />
          <SupplementsTile data={data} date={date} log={log} update={update} onEdit={() => setEditingSupplements(true)} />
        </div>
      </div>

      {openMealId && (
        <MealSheet data={data} update={update} date={date} mealId={openMealId} onMark={mark} onClose={close} />
      )}
      {adding && (
        <AddedMealSheet
          key={adding}
          data={data}
          update={update}
          date={date}
          today={today}
          mealId={adding === 'new' ? undefined : adding}
          onRemove={removeAdded}
          onClose={() => setAdding(null)}
        />
      )}
      {quick && (
        <QuickMenu
          title={quick.meal.name}
          value={log.items[quick.meal.id]?.status}
          anchor={quick.anchor}
          onSelect={(status) => update((current) => applyStatus(current, date, quick.meal.id, status))}
          onClose={() => setQuick(null)}
        />
      )}
      {menu && (
        <DayMenu anchor={menu} onClose={() => setMenu(null)}>
          {!isToday && (
            <button
              type="button"
              role="menuitem"
              onClick={() =>
                closeMenuThen(() => {
                  announceDayChange(today, 'next')
                  window.location.hash = '#/'
                })
              }
            >
              <Icon name="today" />
              Ir a hoy
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(null)
              setAdding('new')
            }}
          >
            <Icon name="plus" />
            Agregar comida
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setMenu(null)
              setCopying(true)
            }}
          >
            <Icon name="download" />
            Copiar otro día
          </button>
        </DayMenu>
      )}
      {copying && <CopyDaySheet data={data} date={date} onPick={copyFrom} onClose={() => setCopying(false)} />}
      {editingSupplements && (
        <SupplementsSheet data={data} date={date} update={update} onClose={() => setEditingSupplements(false)} />
      )}
    </div>
  )
}

/** Menú chico que sale del botón "⋯" de la cabecera. */
function DayMenu({ anchor, onClose, children }: { anchor: DOMRect; onClose: () => void; children: ReactNode }) {
  useCloseOnBack(onClose)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && onClose()
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])
  return (
    <div className="quick-backdrop" onClick={onClose}>
      <div
        className="day-menu"
        role="menu"
        aria-label="Opciones del día"
        style={{ top: anchor.bottom + 6, right: Math.max(12, window.innerWidth - anchor.right) }}
        onClick={(event) => event.stopPropagation()}
      >
        {children}
      </div>
    </div>
  )
}

/** "Ahora · 13:00" si ya es su horario, "Sigue · 17:00" si todavía falta; las colaciones no tienen hora. */
function nowKicker(meal: Meal, mains: { meal: Meal; hour: number }[], hour: number): string {
  const timed = mains.find((entry) => entry.meal.id === meal.id)
  if (!timed) return 'Colación'
  return `${timed.hour - LEAD_HOURS <= hour ? 'Ahora' : 'Sigue'} · ${formatTime(timed.hour)}`
}

/** "Fruta o yogur": lo que dice el plan del postre, en una línea. */
const dessertHint = (meal: Meal) => (meal.dessert ?? []).map(sectionHint).filter(Boolean).join(' + ')

const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/** Cuánto se ve el color elegido en la tarjeta antes de pasar a la comida siguiente. */
const FLASH_MS = 700

/**
 * La comida que toca ahora, en grande, con los cuatro estados a mano. Al elegir uno, la tarjeta
 * se pinta de ese color y muestra lo elegido; después se registra y pasa a la siguiente.
 * Tocar el nombre abre la hoja (opciones del plan, postre, contexto y nota).
 */
function NowCard(props: {
  meal: Meal
  kicker: string
  status?: Status
  /** Estado del postre (`null` sin marcar), o `undefined` si la comida no lleva. */
  dessert?: Status | null
  onOpen: () => void
  onMark: (key: string, status: Status) => void
}) {
  const { meal } = props
  const [flash, setFlash] = useState<Status | null>(null)
  const pending = useRef<{ timer: ReturnType<typeof setTimeout>; run: () => void } | null>(null)
  const markRef = useRef(props.onMark)
  markRef.current = props.onMark
  // Si la tarjeta se desmonta con una marca en espera (cambio de día), se registra igual.
  useEffect(
    () => () => {
      if (!pending.current) return
      clearTimeout(pending.current.timer)
      pending.current.run()
      pending.current = null
    },
    [],
  )
  const choose = (status: Status) => {
    if (flash) return
    vibrate()
    const run = () => markRef.current(meal.id, status)
    if (reducedMotion()) {
      run()
      return
    }
    setFlash(status)
    pending.current = {
      run,
      timer: setTimeout(() => {
        pending.current = null
        // Con el postre pendiente la tarjeta sigue en esta comida: vuelve a mostrar los botones.
        setFlash(null)
        run()
      }, FLASH_MS),
    }
  }
  const summary = mealSummary(meal)
  return (
    <section
      className={`now-card${flash || props.status ? ` is-${flash ?? props.status}` : ''}`}
      aria-label={`${props.kicker}: ${meal.name}`}
    >
      <button type="button" className="now-open" onClick={props.onOpen}>
        <span className="now-kicker">{props.kicker}</span>
        <span className="now-name">
          {meal.name}
          <Icon name="right" size={22} />
        </span>
        {summary && <span className="now-summary">{summary}</span>}
        <span className="sr-only">. Ver detalle</span>
      </button>
      {flash ? (
        <p className="now-stamp" role="status">
          <Icon name={flash} size={26} />
          {statusInfo(flash).label}
        </p>
      ) : (
        <div className="now-actions" role="group" aria-label={`Cómo fue ${meal.name.toLowerCase()}`}>
          {STATUSES.map((entry) => (
            <button
              key={entry.value}
              type="button"
              className={`now-choice choice-${entry.value}`}
              aria-label={entry.value === 'done' ? undefined : entry.label}
              aria-pressed={props.status === entry.value}
              onClick={() => choose(entry.value)}
            >
              <Icon name={entry.value} size={entry.value === 'done' ? 22 : 24} />
              {entry.value === 'done' && <span>{entry.label}</span>}
            </button>
          ))}
        </div>
      )}
      {props.dessert !== undefined && !flash && (
        <div className="now-dessert" role="group" aria-label={`Cómo fue el postre de ${meal.name.toLowerCase()}`}>
          <span className="now-dessert-label">
            Postre
            <small>{props.dessert ? statusInfo(props.dessert).label : dessertHint(meal)}</small>
          </span>
          {STATUSES.map((entry) => (
            <button
              key={entry.value}
              type="button"
              className={`now-dessert-choice choice-${entry.value}`}
              aria-label={entry.label}
              aria-pressed={props.dessert === entry.value}
              onClick={() => {
                vibrate()
                props.onMark(dessertKey(meal.id), entry.value)
              }}
            >
              <Icon name={entry.value} size={18} />
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

/**
 * Un punto de la línea del día: neutro y punteado hasta cargarlo, del color de lo elegido después.
 * Tocarlo la pasa a la tarjeta grande; mantenerlo apretado (las del plan) abre las opciones rápidas.
 */
function LineNode(props: {
  name: string
  time: string
  status?: Status
  /** Estado del postre (`null` sin marcar), o `undefined` si no lleva. */
  dessert?: Status | null
  late?: boolean
  selected?: boolean
  onPick: () => void
  onLong?: (anchor: DOMRect) => void
}) {
  const press = useLongPress(props.onLong ?? (() => {}))
  const { status, dessert } = props
  const dessertLabel = dessert === undefined ? '' : `, postre: ${dessert ? statusInfo(dessert).label : 'sin registrar'}`
  return (
    <button
      type="button"
      className={`line-node${status ? ` has-status is-${status}` : ''}${props.selected ? ' is-selected' : ''}${props.late ? ' is-late' : ''}`}
      aria-label={`${props.name}: ${status ? statusInfo(status).label : 'sin registrar'}${dessertLabel}${props.late ? ', te quedó' : ''}`}
      aria-current={props.selected ? 'true' : undefined}
      onClick={props.onPick}
      {...(props.onLong ? press : {})}
    >
      <span className="line-dot" aria-hidden="true">
        {status && <Icon name={status} size={18} />}
        {dessert !== undefined && <i className={`line-dessert${dessert ? ` is-${dessert}` : ''}`} />}
      </span>
      <span className="line-name">{props.name}</span>
      <span className="line-time">{props.time}</span>
    </button>
  )
}

/**
 * Comidas del día en el orden del plan: las principales según su horario y las colaciones
 * donde el plan las puso. `hour` es `null` para las que no tienen horario.
 */
function dayLine(plan: Plan, times?: MealTimes): { meal: Meal; hour: number | null }[] {
  const mains = orderedMains(plan, times)
  let next = 0
  return plan.meals.map((meal) =>
    meal.kind === 'meal' ? { meal: mains[next]!.meal, hour: mains[next++]!.hour } : { meal, hour: null },
  )
}

/** "Ayer", "Anteayer" o el día de la semana con mayúscula. */
function relativeDay(date: string, today: string): string {
  if (addDays(date, 1) === today) return 'Ayer'
  if (addDays(date, 2) === today) return 'Anteayer'
  const day = longWeekday(date)
  return day.charAt(0).toUpperCase() + day.slice(1)
}

const RING_R = 44
const RING_C = 2 * Math.PI * RING_R

/**
 * Cuántas comidas registraste, en un círculo con el color de lo que elegiste en cada una.
 * Cuenta lo mismo que el resto de la app: comidas del plan, postres y comidas agregadas.
 */
function DayRing({ log, keys }: { log: DayLog; keys: string[] }) {
  const counts = STATUSES.map((entry) => ({
    ...entry,
    count: keys.filter((key) => log.items[key]?.status === entry.value).length,
  }))
  const total = keys.length
  const logged = counts.reduce((sum, entry) => sum + entry.count, 0)
  const left = total - logged
  let start = 0
  const arcs = counts
    .filter((entry) => entry.count > 0)
    .map((entry) => {
      const length = (entry.count / Math.max(1, total)) * RING_C
      const arc = { status: entry.value, length, start }
      start += length
      return arc
    })
  return (
    <section className="day-ring" aria-label={`Registraste ${logged} de ${total} comidas`}>
      <span className="ring" aria-hidden="true">
        <svg viewBox="0 0 104 104">
          <circle className="ring-track" cx="52" cy="52" r={RING_R} />
          {arcs.map((arc) => (
            <circle
              key={arc.status}
              className={`ring-arc is-${arc.status}`}
              cx="52"
              cy="52"
              r={RING_R}
              strokeDasharray={`${Math.max(0, arc.length - (arcs.length > 1 ? 3 : 0))} ${RING_C}`}
              strokeDashoffset={-arc.start}
            />
          ))}
        </svg>
        <span className="ring-value">
          {logged}
          <small>/{total}</small>
          <span>comidas</span>
        </span>
      </span>
      <div className="ring-text">
        <p className="ring-headline">
          {left === 0 ? '¡Registraste todo!' : left === 1 ? 'Te falta 1 comida' : `Te faltan ${left} comidas`}
        </p>
        {/* Sin nada cargado, la leyenda explica los colores; después, cuenta cuántas de cada uno. */}
        <ul className="ring-legend">
          {counts
            .filter((entry) => logged === 0 || entry.count > 0)
            .map((entry) => (
              <li key={entry.value}>
                <i className={`is-${entry.value}`} />
                {entry.label}
                {logged > 0 && <b>{entry.count}</b>}
              </li>
            ))}
        </ul>
      </div>
    </section>
  )
}

/** Entreno: toda la tarjeta es el interruptor. */
function TrainingTile({ data, date, log, update }: { data: AppData; date: string; log: DayLog; update: Update }) {
  const trained = Boolean(log.trained)
  const goal = trainingGoal(data)
  const count = weekTraining(data, date)
  return (
    <button
      type="button"
      className="tile training-tile"
      aria-pressed={trained}
      onClick={() => update((current) => toggleTrained(current, date))}
    >
      <span className="tile-head">
        <span className="tile-label">{goal ? `Entreno · ${count} de ${goal}` : 'Entreno'}</span>
        <Icon name="entreno" size={22} />
      </span>
      <span className="tile-title">{trained ? '¡Entrenaste!' : '¿Entrenaste?'}</span>
    </button>
  )
}

/** Agua: la tarjeta se llena como un vaso; − y + suman o restan un vaso. */
function WaterTile(props: { date: string; log: DayLog; liters: number; update: Update }) {
  const { date, log, update } = props
  const format = (ml: number) => (ml / 1000).toLocaleString('es-AR')
  const targetMl = props.liters * 1000
  const level = Math.min(1, log.waterMl / targetMl)
  const add = (deltaMl: number) => update((current) => changeWater(current, date, deltaMl))
  return (
    <section className="tile water-tile" aria-label="Agua">
      <div className="water-fill" style={{ height: `${level * 100}%` }} aria-hidden="true">
        <svg className="water-wave" viewBox="0 0 780 16" preserveAspectRatio="none">
          <path d="M0 8 Q 48.75 0 97.5 8 T 195 8 T 292.5 8 T 390 8 T 487.5 8 T 585 8 T 682.5 8 T 780 8 V 16 H 0 Z" />
        </svg>
      </div>
      <div className="water-content">
        <span className="water-amount">
          <span className="tile-label">Agua</span>
          <span className="tile-value">
            {format(log.waterMl)}
            <small> / {format(targetMl)} L</small>
          </span>
        </span>
        <div className="water-buttons">
          <button
            type="button"
            className="water-minus"
            aria-label={`Restar ${WATER_STEP_ML} ml`}
            disabled={log.waterMl === 0}
            onClick={() => add(-WATER_STEP_ML)}
          >
            <Icon name="minus" />
          </button>
          <button type="button" className="water-plus" aria-label={`Sumar ${WATER_STEP_ML} ml`} onClick={() => add(WATER_STEP_ML)}>
            <Icon name="plus" />
          </button>
        </div>
      </div>
    </section>
  )
}

/** Suplementos: cada uno se marca por separado; "Editar" abre la hoja para sumar o quitar. */
function SupplementsTile(props: { data: AppData; date: string; log: DayLog; update: Update; onEdit: () => void }) {
  const { data, date, log, update } = props
  const list = supplementsFor(data, date)
  const taken = new Set(log.supplements ?? [])
  const count = list.filter((entry) => taken.has(entry.id)).length
  return (
    <section className="tile supplements-tile" aria-labelledby={`suplementos-${date}`}>
      <span className="tile-head">
        <span className="tile-label" id={`suplementos-${date}`}>
          {list.length ? `Suplementos · ${count} de ${list.length}` : 'Suplementos'}
        </span>
        <button type="button" className="tile-edit" onClick={props.onEdit}>
          {list.length ? 'Editar' : 'Agregar'}
        </button>
      </span>
      {list.length > 0 ? (
        <ul className="supplement-chips">
          {list.map((entry) => (
            <li key={entry.id}>
              <button
                type="button"
                className="supplement-chip"
                aria-pressed={taken.has(entry.id)}
                onClick={() => update((current) => toggleSupplement(current, date, entry.id))}
              >
                {taken.has(entry.id) && <Icon name="done" size={14} />}
                <span className="supplement-name">{entry.name}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <span className="tile-foot">Los que tomás todos los días</span>
      )}
    </section>
  )
}

/** Hoja para sumar o quitar suplementos; los días anteriores no cambian. */
function SupplementsSheet(props: { data: AppData; date: string; update: Update; onClose: () => void }) {
  const { data, date, update, onClose } = props
  useCloseOnBack(onClose)
  const panel = useRef<HTMLDivElement>(null)
  useSheetDismiss(panel, onClose)
  const [text, setText] = useState('')
  const list = supplementsFor(data, date)
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        ref={panel}
        className="sheet supplements-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="supplements-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-handle" aria-hidden="true" />
        <header className="supplements-sheet-head">
          <h2 id="supplements-title">Suplementos</h2>
          <button type="button" className="pill-button small primary" onClick={onClose}>
            Listo
          </button>
        </header>
        <p className="hint">Los que tomás todos los días. Los días anteriores no cambian.</p>
        <ul className="supplements-list">
          {list.map((entry) => (
            <li key={entry.id}>
              <span>{entry.name}</span>
              <button
                type="button"
                className="link danger"
                aria-label={`Quitar ${entry.name}`}
                onClick={() => update((current) => removeSupplement(current, date, entry.id))}
              >
                Quitar
              </button>
            </li>
          ))}
          <li>
            <form
              className="supplements-add"
              onSubmit={(event) => {
                event.preventDefault()
                const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
                update((current) => addSupplement(current, date, id, text))
                setText('')
              }}
            >
              <input
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="Ej. vitamina D"
                aria-label="Suplemento que tomás todos los días"
                maxLength={60}
              />
              <button type="submit" className="pill-button small primary" disabled={!text.trim()}>
                Agregar
              </button>
            </form>
          </li>
        </ul>
      </div>
    </div>
  )
}

/** Agua, entrenamiento y suplementos: secciones propias del día, con su color e ícono, no extras. */
export function Habits(props: { data: AppData; date: string; log: DayLog; liters: number; update: Update }) {
  return (
    <div className="habits">
      {props.liters > 0 && <WaterStrip date={props.date} log={props.log} liters={props.liters} update={props.update} hint />}
      <TrainingCard data={props.data} date={props.date} log={props.log} update={props.update} />
      <SupplementsCard data={props.data} date={props.date} log={props.log} update={props.update} />
    </div>
  )
}

/**
 * Franja de agua, la misma en celu y web: barritas por vaso, monto y − / + de un vaso.
 * Con `hint` (web) suma debajo cuánto falta para la meta.
 */
function WaterStrip(props: { date: string; log: DayLog; liters: number; update: Update; hint?: boolean }) {
  const { date, log, update } = props
  const format = (ml: number) => (ml / 1000).toLocaleString('es-AR')
  const targetMl = props.liters * 1000
  const filled = Math.floor(log.waterMl / WATER_STEP_ML)
  // Si tomaste más que la meta, aparecen barritas extra para que se vea lo cargado.
  const glasses = Math.max(Math.ceil(targetMl / WATER_STEP_ML), filled)
  const remaining = Math.max(0, targetMl - log.waterMl)
  const extra = Math.max(0, log.waterMl - targetMl)
  const add = (deltaMl: number) => update((current) => changeWater(current, date, deltaMl))
  return (
    <div className="strip-water-wrap">
      <div className="strip-water">
        <div className="strip-main">
          <Icon name="agua" size={22} />
          <span className="strip-name">Agua</span>
          <span className="strip-glasses" aria-hidden="true">
            {Array.from({ length: glasses }, (_, index) => (
              <i key={index} className={index < filled ? 'full' : undefined} />
            ))}
          </span>
          <span className="strip-amount">
            {format(log.waterMl)}
            <small>/{format(targetMl)} L</small>
          </span>
        </div>
        <button
          type="button"
          className={log.waterMl > 0 ? 'icon-button' : 'icon-button disabled'}
          aria-label={`Restar ${WATER_STEP_ML} ml`}
          disabled={log.waterMl === 0}
          onClick={() => add(-WATER_STEP_ML)}
        >
          <Icon name="minus" />
        </button>
        <button type="button" className="icon-button primary" aria-label={`Sumar ${WATER_STEP_ML} ml`} onClick={() => add(WATER_STEP_ML)}>
          <Icon name="plus" />
        </button>
      </div>
      {props.hint && (
        <p className="strip-hint">
          {remaining > 0
            ? `Te faltan ${format(remaining)} L`
            : extra > 0
              ? `Llegaste a la meta (+${format(extra)} L)`
              : 'Llegaste a la meta'}
        </p>
      )}
    </div>
  )
}

function TrainingCard(props: { data: AppData; date: string; log: DayLog; update: Update }) {
  const { data, date, log, update } = props
  const trained = Boolean(log.trained)
  const goal = trainingGoal(data)
  const count = weekTraining(data, date)
  const progress = goal ? (count >= goal ? ` · objetivo de la semana cumplido` : ` · ${count} de ${goal} en la semana`) : ''
  return (
    <button
      type="button"
      className="habit habit-entreno"
      aria-pressed={trained}
      onClick={() => update((current) => toggleTrained(current, date))}
    >
      <span className="habit-head">
        <span className="meal-badge">
          <Icon name="entreno" size={24} />
        </span>
        <span className="habit-title">
          <span className="habit-name">Entrenamiento</span>
          <span className="habit-sub">
            {trained ? 'Entrenaste' : 'Tocá si entrenaste'}
            {progress}
          </span>
          {goal > 0 && (
            <span className="training-pips" aria-hidden="true">
              {Array.from({ length: goal }, (_, index) => (
                <i key={index} className={index < count ? 'on' : undefined} />
              ))}
            </span>
          )}
        </span>
        <span className="habit-toggle" aria-hidden="true">
          {trained && <Icon name="done" size={22} />}
        </span>
      </span>
    </button>
  )
}

/**
 * Los suplementos se cargan acá mismo, una vez: desde ese día aparecen solos.
 * "Editar" deja agregar más o quitar alguno (los días anteriores no cambian).
 */
function SupplementsCard(props: { data: AppData; date: string; log: DayLog; update: Update }) {
  const { data, date, log, update } = props
  const list = supplementsFor(data, date)
  const taken = new Set(log.supplements ?? [])
  const count = list.filter((entry) => taken.has(entry.id)).length
  const [editing, setEditing] = useState(false)
  const [text, setText] = useState('')
  const showForm = editing || list.length === 0
  const sub =
    list.length === 0
      ? 'Agregá los que tomás todos los días'
      : editing
        ? 'Los días anteriores no cambian'
        : count === list.length
          ? 'Tomaste todos'
          : count === 0
            ? 'Tocá los que tomaste'
            : `Tomaste ${count} de ${list.length}`
  return (
    <section
      className={`habit habit-suplementos${list.length > 0 && count === list.length && !editing ? ' complete' : ''}`}
      aria-labelledby={`suplementos-${date}`}
    >
      <div className="habit-head">
        <span className="meal-badge">
          <Icon name="suplementos" size={24} />
        </span>
        <div className="habit-title">
          <h3 id={`suplementos-${date}`} className="habit-name">
            Suplementos
          </h3>
          <p className="habit-sub">{sub}</p>
        </div>
        {list.length > 0 && (
          <button type="button" className="link" aria-pressed={editing} onClick={() => setEditing(!editing)}>
            {editing ? 'Listo' : 'Editar'}
          </button>
        )}
      </div>
      {list.length > 0 && (
        <ul className="supplements">
          {list.map((entry) =>
            editing ? (
              <li key={entry.id}>
                <span className="supplement editing">
                  <span>{entry.name}</span>
                  <button
                    type="button"
                    className="icon-button"
                    aria-label={`Quitar ${entry.name}`}
                    onClick={() => update((current) => removeSupplement(current, date, entry.id))}
                  >
                    <Icon name="close" size={18} />
                  </button>
                </span>
              </li>
            ) : (
              <li key={entry.id}>
                <button
                  type="button"
                  className="supplement"
                  aria-pressed={taken.has(entry.id)}
                  onClick={() => update((current) => toggleSupplement(current, date, entry.id))}
                >
                  <span className="supplement-check" aria-hidden="true">
                    {taken.has(entry.id) && <Icon name="done" size={16} />}
                  </span>
                  {entry.name}
                </button>
              </li>
            ),
          )}
        </ul>
      )}
      {showForm && (
        <form
          className="inline-form"
          onSubmit={(event) => {
            event.preventDefault()
            const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`
            update((current) => addSupplement(current, date, id, text))
            setText('')
            // Queda abierto para sumar el siguiente; "Listo" lo cierra.
            setEditing(true)
          }}
        >
          <input
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder="Ej. creatina"
            aria-label="Suplemento que tomás todos los días"
            maxLength={60}
          />
          <button type="submit" className="button" disabled={!text.trim()}>
            Agregar
          </button>
        </form>
      )}
    </section>
  )
}

export function CopyDaySheet(props: { data: AppData; date: string; onPick: (from: string) => void; onClose: () => void }) {
  const { data, date } = props
  const days = copyableDays(data, date)
  const replacing = hasLogged(data.days[date])
  useCloseOnBack(props.onClose)
  const panel = useRef<HTMLDivElement>(null)
  useSheetDismiss(panel, props.onClose)
  return (
    <div className="sheet-backdrop" onClick={props.onClose}>
      <div
        ref={panel}
        className="sheet copy-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Copiar otro día"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="sheet-header copy-header">
          <h2>Copiar otro día</h2>
          <button type="button" className="icon-button" aria-label="Cerrar" onClick={props.onClose}>
            <Icon name="close" />
          </button>
        </header>
        <p className="hint">
          Copia comidas (también las agregadas), agua, entrenamiento y suplementos{replacing ? ', y reemplaza lo que ya cargaste hoy' : ''}. Podés deshacerlo.
        </p>
        {days.length === 0 && <p className="hint">Todavía no hay días anteriores con registro.</p>}
        <ul className="copy-list">
          {days.map((day) => {
            const score = dayScore(data, day)
            return (
              <li key={day}>
                <button type="button" className="copy-day" onClick={() => props.onPick(day)}>
                  <strong>{formatDay(day)}</strong>
                  <small>
                    {score.logged} de {score.total} registradas
                  </small>
                </button>
              </li>
            )
          })}
        </ul>
        <label className="field">
          Otra fecha
          <input
            type="date"
            max={addDays(date, -1)}
            onChange={(event) => event.target.value && data.days[event.target.value] && props.onPick(event.target.value)}
          />
        </label>
      </div>
    </div>
  )
}
