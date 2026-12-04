import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  announceDayChange,
  DateNav,
  ProgressRing,
  PlanOptions,
  StatusChoices,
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
import { addDays, dayAndMonth, formatDay, longWeekday } from '../domain/dates'
import { mealTheme } from '../domain/mealTheme'
import { mealSummary } from '../domain/parsing'
import { focusMeal, nextMeal, orderedMains, pendingMeals, snackMeals } from '../domain/schedule'
import {
  addedKey,
  addedMeals,
  addSupplement,
  applyStatus,
  changeWater,
  copyableDays,
  copyDay,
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
  statusInfo,
  supplementsFor,
  toggleSupplement,
  toggleTrained,
  WATER_STEP_ML,
} from '../domain/tracking'
import { trainingGoal, weekTraining } from '../domain/summary'
import type { AddedMeal, AppData, DayLog, Meal, Status } from '../domain/types'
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

/** Aviso de cómo marcar con el círculo: se muestra hasta usarlo o cerrarlo una vez. */
const MARK_HINT_KEY = 'hint:marcar-circulo'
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
  const [focusId, setFocusId] = useState(() => (isToday ? (focusMeal(plan, log, hour, times)?.id ?? null) : null))
  const focus = plan.meals.find((meal) => meal.id === focusId) ?? null
  const pending = isToday ? pendingMeals(plan, log, hour, times).filter((meal) => meal.id !== focusId) : []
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

  const [showMarkHint, setShowMarkHint] = useState(() => !readFlag(MARK_HINT_KEY))
  const dismissMarkHint = () => {
    setShowMarkHint(false)
    writeFlag(MARK_HINT_KEY)
  }

  /**
   * Toque en el círculo de una comida: sin marcar, la marca como el plan (lo más común) con Deshacer;
   * ya marcada, abre las opciones para cambiarla en vez de pisarla con un toque suelto.
   */
  const quickMark = (meal: Meal, anchor: DOMRect) => {
    if (showMarkHint) dismissMarkHint()
    if (log.items[meal.id]?.status) {
      setQuick({ meal, anchor })
      return
    }
    update((current) => applyStatus(current, date, meal.id, 'done'))
    notify({
      text: `${meal.name}: como el plan`,
      action: { label: 'Deshacer', run: () => update((current) => applyStatus(current, date, meal.id, undefined)) },
    })
  }

  const mains = orderedMains(plan, times)
  const focusIsSnack = focus?.kind === 'snack'
  const focusIndex = mains.findIndex((entry) => entry.meal.id === focusId)
  const snacks = snackMeals(plan).filter((meal) => !(focusIsSnack && meal.id === focusId))
  const nowCard = focus && (
    <NowCard
      key={focus.id}
      meal={focus}
      log={log}
      onMark={mark}
      onOpen={() => open(focus.id)}
      onNext={() => setFocusId(focusMeal(plan, dayLog(data, date), currentHour(), times)?.id ?? null)}
    />
  )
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
        <DateNav
          unit="Día"
          eyebrow={
            <>
              {isToday ? `Hoy · ${longWeekday(date)}` : longWeekday(date)}
              <span className="day-count" aria-live="polite">
                <ProgressRing value={score.total ? score.logged / score.total : 0} />
                {score.logged}/{score.total}
                <span className="sr-only"> registradas</span>
              </span>
            </>
          }
          title={dayAndMonth(date)}
          previous={`#/dia/${addDays(date, -1)}`}
          next={date < today ? `#/dia/${addDays(date, 1)}` : null}
          onNavigate={(direction) => announceDayChange(addDays(date, direction === 'next' ? 1 : -1), direction)}
          actions={
            <button
              type="button"
              className="icon-button quiet"
              aria-label="Más opciones del día"
              aria-haspopup="menu"
              aria-expanded={Boolean(menu)}
              onClick={(event) => setMenu(event.currentTarget.getBoundingClientRect())}
            >
              <Icon name="more" />
            </button>
          }
        />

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

        {showMarkHint && score.marked < score.total && (
          <div className="banner has-close mark-hint">
            <span>
              Tocá el círculo de una comida para marcarla <strong>como el plan</strong>. Mantenelo apretado para las
              otras opciones.
            </span>
            <button type="button" className="banner-close" aria-label="Cerrar aviso" onClick={dismissMarkHint}>
              <Icon name="close" size={18} />
            </button>
          </div>
        )}

        {!focus && isToday && score.marked > 0 && <p className="done-message">Registraste todas las comidas de hoy.</p>}
        {focusIsSnack && nowCard}

        {/* La comida actual se abre dentro de la lista: el día entero entra en una pantalla. */}
        <h2 className="sr-only">{isToday ? 'Tu día' : 'Comidas'}</h2>
        <ul className="day-list">
          {mains.map(({ meal }, index) => {
            const position = focusIndex < 0 || index < focusIndex ? '' : index === focusIndex ? 'current' : 'upcoming'
            return (
              <li key={meal.id} className={position}>
                {position === 'current' ? (
                  nowCard
                ) : (
                  <DayRow
                    meal={meal}
                    log={log}
                    overdue={pending.some((entry) => entry.id === meal.id)}
                    onOpen={() => open(meal.id)}
                    onMark={(anchor) => quickMark(meal, anchor)}
                    onLong={(anchor) => setQuick({ meal, anchor })}
                  />
                )}
              </li>
            )
          })}
        </ul>
        {snacks.length > 0 && (
          <div className="snack-row">
            <h2 className="snack-label">Colaciones</h2>
            <ul className="snack-chips">
              {snacks.map((meal) => (
                <li key={meal.id}>
                  <SnackChip
                    meal={meal}
                    log={log}
                    onOpen={() => open(meal.id)}
                    onMark={(anchor) => quickMark(meal, anchor)}
                    onLong={(anchor) => setQuick({ meal, anchor })}
                  />
                </li>
              ))}
            </ul>
          </div>
        )}

        <AddedMeals log={log} onOpen={(id) => setAdding(id)} onAdd={() => setAdding('new')} />

        <h2 className="sr-only">Agua, entrenamiento y suplementos</h2>
        <HabitStrip data={data} date={date} log={log} liters={plan.waterLiters} update={update} />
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

/** La comida actual, abierta dentro de la lista del día. */
function NowCard(props: {
  meal: Meal
  log: DayLog
  onMark: (key: string, status: Status) => void
  onOpen: () => void
  onNext: () => void
}) {
  const { meal, log } = props
  const status = log.items[meal.id]?.status
  const dessertStatus = log.items[dessertKey(meal.id)]?.status
  const complete = Boolean(status) && (!meal.dessert || Boolean(dessertStatus))
  const theme = mealTheme(meal)
  const summary = mealSummary(meal)
  // Plegado por defecto: la frase alcanza para saber qué comer y deja ver el resto del día.
  const [showOptions, setShowOptions] = useState(false)

  return (
    <section className={`now theme-${theme}`} aria-labelledby="now-title">
      <div className="now-head">
        <StatusIcon status={status} size={28} />
        <h2 id="now-title">{meal.name}</h2>
        <span className="now-tag">{meal.kind === 'snack' ? 'Pendiente' : 'Ahora'}</span>
      </div>
      {summary && (
        <p className="now-summary">
          {summary}{' '}
          <button
            type="button"
            className="link"
            aria-expanded={showOptions}
            aria-controls="now-options"
            onClick={() => setShowOptions((open) => !open)}
          >
            {showOptions ? 'Ocultar opciones' : 'Opciones'}
          </button>
        </p>
      )}
      {showOptions && (
        <div id="now-options" className="now-options">
          <PlanOptions sections={[...meal.sections, ...(meal.dessert ?? [])]} />
        </div>
      )}
      <StatusChoices variant="row" label={`Cómo fue ${meal.name}`} value={status} onSelect={(s) => props.onMark(meal.id, s)} />
      <div className="now-extra">
        {meal.dessert ? (
          <>
            <h3>Postre</h3>
            <StatusChoices
              variant="icons"
              label="Cómo fue el postre"
              value={dessertStatus}
              onSelect={(s) => props.onMark(dessertKey(meal.id), s)}
            />
            <span className="now-divider" aria-hidden="true" />
            <button type="button" className="icon-button quiet" aria-label="Nota y contexto" onClick={props.onOpen}>
              <Icon name="note" />
            </button>
          </>
        ) : (
          <button type="button" className="link" onClick={props.onOpen}>
            Nota y contexto
          </button>
        )}
      </div>
      {complete && (
        <button type="button" className="button block now-next" onClick={props.onNext}>
          Siguiente
          <Icon name="right" size={18} />
        </button>
      )}
    </section>
  )
}

interface RowProps {
  meal: Meal
  log: DayLog
  onOpen: () => void
  /** Toque en el círculo: marca como el plan (o abre las opciones si ya estaba marcada). */
  onMark: (anchor: DOMRect) => void
  onLong: (anchor: DOMRect) => void
}

/** Etiqueta del círculo: qué hace tocarlo según el estado actual. */
const markLabel = (name: string, status?: Status) =>
  status ? `${name}: ${statusInfo(status).label.toLowerCase()}. Cambiar` : `Marcar ${name.toLowerCase()} como el plan`

/**
 * Círculo de estado como botón propio: un toque marca, mantenerlo apretado abre las opciones.
 * Lo que sigue (nombre y estado) abre la hoja con nota y contexto.
 */
function MarkButton({ meal, status, size, onMark, onLong }: {
  meal: Meal
  status?: Status
  size: number
  onMark: (anchor: DOMRect) => void
  onLong: (anchor: DOMRect) => void
}) {
  const press = useLongPress(onLong)
  return (
    <button
      type="button"
      className="row-mark"
      aria-label={markLabel(meal.name, status)}
      onClick={(event) => {
        vibrate()
        onMark(event.currentTarget.getBoundingClientRect())
      }}
      {...press}
    >
      <StatusIcon status={status} size={size} />
    </button>
  )
}

/**
 * Una línea por comida: estado, nombre y, si tiene, la piedrita del postre.
 * `overdue`: ya pasó su horario sin registrar (reemplaza al aviso "Te quedó sin registrar").
 */
function DayRow({ meal, log, overdue, onOpen, onMark, onLong }: RowProps & { overdue: boolean }) {
  const press = useLongPress(onLong)
  const entry = log.items[meal.id]
  const dessertEntry = meal.dessert ? log.items[dessertKey(meal.id)] : undefined
  const dessert = dessertEntry?.status
  const hasNote = Boolean(entry?.note?.trim() || dessertEntry?.note?.trim())
  const theme = mealTheme(meal)
  return (
    <div className="day-row split">
      <MarkButton meal={meal} status={entry?.status} size={28} onMark={onMark} onLong={onLong} />
      <button type="button" className="row-open" onClick={onOpen} {...press}>
        <span className="row-title">
          <span className="row-name">{meal.name}</span>
          {hasNote && (
            <>
              <Icon name="note" size={16} />
              <span className="sr-only">(con nota)</span>
            </>
          )}
          {meal.dessert && (
            <span className="row-dessert">
              <StatusIcon status={dessert} size={14} />
              postre
              <span className="sr-only">: {dessert ? statusInfo(dessert).label.toLowerCase() : 'sin registrar'}</span>
            </span>
          )}
        </span>
        <span className={`row-status ${entry?.status ? `text-${entry.status}` : overdue ? 'is-overdue' : ''}`}>
          {entry?.status ? statusInfo(entry.status).label : overdue ? 'Te quedó' : 'Sin registrar'}
        </span>
        <span className={`row-tint theme-${theme}`} aria-hidden="true" />
      </button>
    </div>
  )
}

function SnackChip({ meal, log, onOpen, onMark, onLong }: RowProps) {
  const press = useLongPress(onLong)
  const entry = log.items[meal.id]
  return (
    <span className="snack-chip split">
      <MarkButton meal={meal} status={entry?.status} size={22} onMark={onMark} onLong={onLong} />
      <button type="button" className="chip-open" onClick={onOpen} {...press}>
        {meal.name}
        <span className="sr-only">
          : {entry?.status ? statusInfo(entry.status).label : 'sin registrar'}
          {entry?.combined && ', combinada'}
        </span>
      </button>
    </span>
  )
}

/**
 * Comidas fuera del plan agregadas al día. Se ven como las del plan (estado y
 * nombre) porque cuentan igual en el registro y el cumplimiento.
 */
function AddedMeals({ log, onOpen, onAdd }: { log: DayLog; onOpen: (id: string) => void; onAdd: () => void }) {
  const added = addedMeals(log)
  return (
    <div className="added-meals">
      {added.length > 0 && (
        <>
          <h2 className="snack-label">Agregadas</h2>
          <ul className="day-list added-list">
            {added.map((meal) => (
              <li key={meal.id}>
                <AddedRow meal={meal} log={log} onOpen={() => onOpen(meal.id)} />
              </li>
            ))}
          </ul>
        </>
      )}
      <button type="button" className="add-meal" onClick={onAdd}>
        <Icon name="plus" size={18} />
        Agregar comida
      </button>
    </div>
  )
}

function AddedRow({ meal, log, onOpen }: { meal: AddedMeal; log: DayLog; onOpen: () => void }) {
  const entry = log.items[addedKey(meal.id)]
  const hasNote = Boolean(entry?.note?.trim())
  return (
    <button type="button" className="day-row" onClick={onOpen}>
      <StatusIcon status={entry?.status} size={28} />
      <span className="row-title">
        <span className="row-name">{meal.name}</span>
        {meal.time && <span className="row-time">{meal.time}</span>}
        {hasNote && (
          <>
            <Icon name="note" size={16} />
            <span className="sr-only">(con nota)</span>
          </>
        )}
      </span>
      <span className={`row-status ${entry?.status ? `text-${entry.status}` : ''}`}>
        {entry?.status ? statusInfo(entry.status).label : 'Sin registrar'}
      </span>
      <span className="row-tint theme-otra" aria-hidden="true" />
    </button>
  )
}

/**
 * Agua, entrenamiento y suplementos en una franja: lo de todos los días se marca de un toque.
 * El agua se suma y resta ahí mismo; la lista de suplementos se despliega abajo.
 */
function HabitStrip(props: { data: AppData; date: string; log: DayLog; liters: number; update: Update }) {
  const { data, date, log, liters, update } = props
  const [open, setOpen] = useState<'suplementos' | null>(null)
  const toggle = (which: 'suplementos') => setOpen((current) => (current === which ? null : which))
  const detailRef = useRef<HTMLDivElement>(null)
  // El detalle se abre debajo de la franja, casi siempre tapado por la barra de abajo:
  // lo traemos a la vista para que el toque tenga una respuesta visible.
  useEffect(() => {
    if (!open || !detailRef.current) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    detailRef.current.scrollIntoView({ block: 'nearest', behavior: reduce ? 'auto' : 'smooth' })
  }, [open])
  const trained = Boolean(log.trained)
  const goal = trainingGoal(data)
  const weekCount = weekTraining(data, date)
  const list = supplementsFor(data, date)
  const taken = list.filter((entry) => (log.supplements ?? []).includes(entry.id)).length

  return (
    <div className="habit-strip">
      {liters > 0 && <WaterStrip date={date} log={log} liters={liters} update={update} />}
      <div className="strip-pair">
        <button
          type="button"
          className="strip-tile strip-entreno"
          aria-pressed={trained}
          onClick={() => update((current) => toggleTrained(current, date))}
        >
          <Icon name="entreno" size={22} />
          <span className="strip-text">
            <span className="strip-name">Entreno</span>
            <span className="strip-sub">{goal ? `Semana: ${weekCount}/${goal}` : trained ? 'Entrenaste' : '¿Entrenaste?'}</span>
          </span>
          <span className="strip-check" aria-hidden="true">
            {trained && <Icon name="done" size={16} />}
          </span>
        </button>
        <button
          type="button"
          className="strip-tile strip-suplementos"
          aria-expanded={open === 'suplementos'}
          onClick={() => toggle('suplementos')}
        >
          <Icon name="suplementos" size={22} />
          <span className="strip-text">
            <span className="strip-name">Suplementos</span>
            <span className="strip-sub">{list.length === 0 ? 'Agregar' : `${taken} de ${list.length}`}</span>
          </span>
          <span className="strip-chevron" aria-hidden="true">
            <Icon name="right" size={18} />
          </span>
        </button>
      </div>
      {open && (
        <div ref={detailRef} className="strip-detail">
          {open === 'suplementos' && <SupplementsCard data={data} date={date} log={log} update={update} />}
        </div>
      )}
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
                    {score.marked} de {score.total} registradas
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
