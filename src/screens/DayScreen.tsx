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
import { Icon, StatusIcon } from '../components/icons'
import { addDays, formatDay, longWeekday, monthName, parseISODate, weekDates, weekdayInitial } from '../domain/dates'
import { mealSummary } from '../domain/parsing'
import { focusMeal, formatTime, LEAD_HOURS, nextMeal, orderedMains, pendingMeals, snackMeals } from '../domain/schedule'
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
import type { AppData, DayLog, Meal, Status } from '../domain/types'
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
  const goTo = (direction: DayDirection) => {
    const target = addDays(date, direction === 'next' ? 1 : -1)
    announceDayChange(target, direction)
    window.location.hash = `#/dia/${target}`
  }
  const swipe = useSwipe<HTMLDivElement>({
    left: date < today ? () => goTo('next') : undefined,
    right: () => goTo('previous'),
    enabled: !openMealId && !copying && !quick && !menu && !adding,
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
  const snacks = snackMeals(plan)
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
          <h1 className="day-date">
            <span className="day-num">{parseISODate(date).getDate()}</span>
            <span className="day-label">
              {isToday ? `hoy, ${longWeekday(date)}` : longWeekday(date)}
              <br />
              {monthName(date).toLowerCase()}
            </span>
          </h1>
          <div className="day-head-actions">
            <button
              type="button"
              className="round-button"
              aria-label="Más opciones del día"
              aria-haspopup="menu"
              aria-expanded={Boolean(menu)}
              onClick={(event) => setMenu(event.currentTarget.getBoundingClientRect())}
            >
              <Icon name="more" />
            </button>
          </div>
        </header>

        <WeekStrip data={data} date={date} today={today} />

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

        {showHint && score.logged < score.total && (
          <div className="banner has-close status-legend">
            <span className="legend-title">Cada comida toma el color de lo que elegís:</span>
            <ul>
              {STATUSES.map((entry) => (
                <li key={entry.value}>
                  <StatusIcon status={entry.value} size={20} />
                  <span>{entry.label}</span>
                </li>
              ))}
            </ul>
            <button type="button" className="banner-close" aria-label="Cerrar aviso" onClick={dismissHint}>
              <Icon name="close" size={18} />
            </button>
          </div>
        )}

        {focus && isToday && (
          <NowCard
            key={focus.id}
            meal={focus}
            kicker={nowKicker(focus, mains, hour)}
            onOpen={() => open(focus.id)}
            onMark={mark}
          />
        )}
        {!focus && isToday && score.logged > 0 && (
          <section className="now-card is-complete" aria-label="Día completo">
            <p className="now-kicker">Listo</p>
            <h2 className="now-name">¡Día completo!</h2>
            <p className="now-summary">Registraste todas las comidas de hoy.</p>
          </section>
        )}

        <div className="section-head">
          <h2>{isToday ? 'Tu día' : 'Comidas'}</h2>
          <span>Tocá para ver o cambiar</span>
        </div>
        <ul className="meal-pills">
          {mains.map(({ meal, hour: mealHour }) => (
            <li key={meal.id}>
              <MealPill
                name={meal.name}
                time={formatTime(mealHour)}
                status={log.items[meal.id]?.status}
                dessert={meal.dessert ? (log.items[dessertKey(meal.id)]?.status ?? null) : undefined}
                note={hasNote(log, meal.id)}
                current={meal.id === currentId}
                late={pending.some((entry) => entry.id === meal.id)}
                onOpen={() => open(meal.id)}
                onLong={(anchor) => setQuick({ meal, anchor })}
              />
            </li>
          ))}
          {snacks.map((meal) => (
            <li key={meal.id}>
              <MealPill
                name={meal.name}
                status={log.items[meal.id]?.status}
                dessert={meal.dessert ? (log.items[dessertKey(meal.id)]?.status ?? null) : undefined}
                note={hasNote(log, meal.id)}
                current={meal.id === currentId}
                onOpen={() => open(meal.id)}
                onLong={(anchor) => setQuick({ meal, anchor })}
              />
            </li>
          ))}
          {addedMeals(log).map((meal) => (
            <li key={meal.id}>
              <MealPill
                name={meal.name}
                time={meal.time}
                added
                status={log.items[addedKey(meal.id)]?.status}
                note={Boolean(log.items[addedKey(meal.id)]?.note?.trim())}
                onOpen={() => setAdding(meal.id)}
              />
            </li>
          ))}
          <li>
            <button type="button" className="meal-pill add-pill" onClick={() => setAdding('new')}>
              <span className="pill-badge" aria-hidden="true">
                <Icon name="plus" size={20} />
              </span>
              <span className="pill-name">Agregar</span>
              <span className="sr-only"> una comida fuera del plan</span>
            </button>
          </li>
        </ul>

        <h2 className="sr-only">Agua, entrenamiento y suplementos</h2>
        <div className="tile-pair">
          <LoggedTile data={data} date={date} log={log} />
          <TrainingTile data={data} date={date} log={log} update={update} />
        </div>
        {plan.waterLiters > 0 && <WaterTile date={date} log={log} liters={plan.waterLiters} update={update} />}
        <SupplementsCard data={data} date={date} log={log} update={update} />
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

const hasNote = (log: DayLog, mealId: string) =>
  Boolean(log.items[mealId]?.note?.trim() || log.items[dessertKey(mealId)]?.note?.trim())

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
        run()
      }, FLASH_MS),
    }
  }
  const summary = mealSummary(meal)
  return (
    <section className={`now-card${flash ? ` is-${flash}` : ''}`} aria-label={`${props.kicker}: ${meal.name}`}>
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
              onClick={() => choose(entry.value)}
            >
              <Icon name={entry.value} size={entry.value === 'done' ? 22 : 24} />
              {entry.value === 'done' && <span>{entry.label}</span>}
            </button>
          ))}
        </div>
      )}
    </section>
  )
}

/**
 * Una píldora por comida del día: neutra hasta que se carga y del color de lo elegido después.
 * Tocarla abre su hoja; mantenerla apretada (las del plan) abre las opciones rápidas.
 * `dessert`: estado del postre (`null` sin marcar), o `undefined` si no tiene.
 */
function MealPill(props: {
  name: string
  time?: string
  status?: Status
  dessert?: Status | null
  note?: boolean
  current?: boolean
  late?: boolean
  added?: boolean
  onOpen: () => void
  onLong?: (anchor: DOMRect) => void
}) {
  const press = useLongPress(props.onLong ?? (() => {}))
  const { status, dessert } = props
  const label = [
    props.added ? `${props.name} (agregada)` : props.name,
    status ? statusInfo(status).label : 'sin registrar',
    dessert !== undefined ? `postre: ${dessert ? statusInfo(dessert).label.toLowerCase() : 'sin registrar'}` : '',
    props.note ? 'con nota' : '',
    props.late ? 'te quedó sin registrar' : '',
  ]
    .filter(Boolean)
    .join(', ')
  return (
    <button
      type="button"
      className={`meal-pill${status ? ` is-${status}` : ''}${props.current ? ' is-current' : ''}${props.late ? ' is-late' : ''}`}
      aria-label={`${label}. Ver detalle`}
      onClick={props.onOpen}
      {...(props.onLong ? press : {})}
    >
      <span className="pill-time">{props.late ? 'Te quedó' : (props.time ?? '')}</span>
      <span className="pill-badge" aria-hidden="true">
        {status ? <Icon name={status} size={18} /> : <i className="pill-dot" />}
      </span>
      <span className="pill-name">{props.name}</span>
      {(dessert !== undefined || props.note) && (
        <span className="pill-extras" aria-hidden="true">
          {dessert !== undefined && <i className={`pill-dessert${dessert ? ` is-${dessert}` : ''}`} title="Postre" />}
          {props.note && <Icon name="note" size={12} />}
        </span>
      )}
    </button>
  )
}

/** Semana del día que se mira: tocar un día lo abre. Los días futuros no se pueden abrir. */
function WeekStrip({ data, date, today }: { data: AppData; date: string; today: string }) {
  return (
    <nav className="week-strip" aria-label="Días de esta semana">
      {weekDates(date).map((day) => {
        const content = (
          <>
            <span className="week-day-letter">{weekdayInitial(day)}</span>
            <span className="week-day-num">{parseISODate(day).getDate()}</span>
            <i className="week-day-dot" aria-hidden="true" />
          </>
        )
        const className = `week-day${day === today ? ' is-today' : ''}${hasLogged(data.days[day]) ? ' has-log' : ''}`
        return day <= today ? (
          <a
            key={day}
            className={className}
            href={`#/dia/${day}`}
            aria-label={formatDay(day)}
            aria-current={day === date ? 'date' : undefined}
            onClick={() => day !== date && announceDayChange(day, day > date ? 'next' : 'previous')}
          >
            {content}
          </a>
        ) : (
          <span key={day} className={`${className} is-future`} aria-hidden="true">
            {content}
          </span>
        )
      })}
    </nav>
  )
}

/** Cuántas registraste, con una barrita por comida del color de lo que elegiste. */
function LoggedTile({ data, date, log }: { data: AppData; date: string; log: DayLog }) {
  const items = dayChecklist(data, date)
  const logged = items.filter((item) => log.items[item.key]?.status).length
  return (
    <div className="tile logged-tile">
      <span className="tile-label">Registradas</span>
      <span className="tile-value" aria-live="polite">
        {logged}
        <small>/{items.length}</small>
      </span>
      <span className="logged-bars" aria-hidden="true">
        {items.map((item) => {
          const status = log.items[item.key]?.status
          return <i key={item.key} className={status ? `is-${status}` : undefined} />
        })}
      </span>
    </div>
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
      <span className="tile-label">{goal ? `Entreno · ${count} de ${goal}` : 'Entreno'}</span>
      <Icon name="entreno" size={40} />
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
        <div>
          <span className="tile-label">Agua</span>
          <span className="tile-value">
            {format(log.waterMl)}
            <small> / {format(targetMl)} L</small>
          </span>
        </div>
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
