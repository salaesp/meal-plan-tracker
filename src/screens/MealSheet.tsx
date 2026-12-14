import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import { PlanOptions, useSheetDismiss, vibrate } from '../components/common'
import { Icon } from '../components/icons'
import { longWeekday, parseISODate } from '../domain/dates'
import { sectionHint } from '../domain/parsing'
import { formatTime, orderedMains, snackMeals } from '../domain/schedule'
import {
  CONTEXT_GROUPS,
  dayLog,
  dessertKey,
  planForDate,
  setCombined,
  setItem,
  statusInfo,
  toggleContext,
} from '../domain/tracking'
import type { AppData, Section, Status } from '../domain/types'
import type { Update } from '../store/useAppData'

interface Props {
  data: AppData
  update: Update
  date: string
  mealId: string
  onMark: (key: string, status: Status) => void
  onClose: () => void
}

type Direction = 'right' | 'left' | 'up' | 'down'

/** Hacia dónde se desliza cada respuesta: derecha, como el plan; izquierda, no la comí. */
const BY_DIRECTION: Record<Direction, Status> = { right: 'done', up: 'partial', down: 'failed', left: 'skipped' }
const BUTTONS: { status: Status; direction: Direction; arrow: string }[] = [
  { status: 'skipped', direction: 'left', arrow: '←' },
  { status: 'failed', direction: 'down', arrow: '↓' },
  { status: 'partial', direction: 'up', arrow: '↑' },
  { status: 'done', direction: 'right', arrow: '→' },
]
/** Cuánto hay que arrastrar para que cuente como respuesta. */
const THRESHOLD = 90
const FLY_MS = 340

const lines = (sections: Section[]) =>
  sections.map((section) => {
    const hint = sectionHint(section)
    return hint.charAt(0).toUpperCase() + hint.slice(1)
  })

/**
 * Detalle de una comida como una tarjeta que se desliza: a la derecha, como el plan; arriba,
 * parecido; abajo, otra cosa; a la izquierda, no la comí. Los botones de abajo hacen lo mismo.
 * Si la comida tiene postre, después viene su tarjeta. Al responder la última, se cierra sola.
 * "Nota" abre las opciones del plan, el contexto y la nota.
 */
export function MealSheet({ data, update, date, mealId, onMark, onClose }: Props) {
  const screen = useRef<HTMLDivElement>(null)
  const notesPanel = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const [notes, setNotes] = useState(false)
  useSheetDismiss(notesPanel, () => setNotes(false))
  const [stage, setStage] = useState(0)
  const [drag, setDrag] = useState({ x: 0, y: 0, active: false })
  const [flying, setFlying] = useState<Direction | null>(null)
  const start = useRef<{ x: number; y: number; id: number } | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    screen.current?.focus()
    return () => {
      if (timer.current) clearTimeout(timer.current)
      document.body.style.overflow = previousOverflow
      previousFocus?.focus()
    }
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      if (notes) setNotes(false)
      else closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [notes])

  const plan = planForDate(data, date)
  const meal = plan.meals.find((entry) => entry.id === mealId)
  if (!meal) return null

  const log = dayLog(data, date)
  const entry = log.items[meal.id]
  const dessertEntry = meal.dessert ? log.items[dessertKey(meal.id)] : undefined
  const otherSnacks = snackMeals(plan).length - 1
  const timed = orderedMains(plan, data.settings?.mealTimes).find((item) => item.meal.id === meal.id)
  const day = `${longWeekday(date)} ${parseISODate(date).getDate()}`

  const cards = [
    {
      key: meal.id,
      kicker: `${day}${timed ? ` · ${formatTime(timed.hour)}` : ''}`,
      name: meal.name,
      lines: lines(meal.sections),
      status: entry?.status,
    },
    ...(meal.dessert
      ? [
          {
            key: dessertKey(meal.id),
            kicker: `Postre de ${meal.name.toLowerCase()}`,
            name: 'Postre',
            lines: lines(meal.dessert),
            status: dessertEntry?.status,
          },
        ]
      : []),
  ]
  const finished = stage >= cards.length

  const answer = (direction: Direction) => {
    if (flying || finished) return
    const card = cards[stage]!
    const status = BY_DIRECTION[direction]
    vibrate()
    setFlying(direction)
    setDrag({ x: 0, y: 0, active: false })
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    timer.current = setTimeout(
      () => {
        // Volver a elegir lo que ya tenía no lo desmarca: deslizar siempre deja una respuesta.
        if (card.status !== status) onMark(card.key, status)
        setFlying(null)
        const next = stage + 1
        setStage(next)
        if (next >= cards.length) timer.current = setTimeout(() => closeRef.current(), 250)
      },
      reduced ? 0 : FLY_MS,
    )
  }

  const onDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (flying) return
    start.current = { x: event.clientX, y: event.clientY, id: event.pointerId }
    event.currentTarget.setPointerCapture(event.pointerId)
    setDrag({ x: 0, y: 0, active: true })
  }
  const onMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (!start.current || start.current.id !== event.pointerId) return
    setDrag({ x: event.clientX - start.current.x, y: event.clientY - start.current.y, active: true })
  }
  const onUp = () => {
    if (!start.current) return
    start.current = null
    const ax = Math.abs(drag.x)
    const ay = Math.abs(drag.y)
    if (Math.max(ax, ay) < THRESHOLD) {
      setDrag({ x: 0, y: 0, active: false })
      return
    }
    answer(ax > ay ? (drag.x > 0 ? 'right' : 'left') : drag.y < 0 ? 'up' : 'down')
  }

  // Mientras se arrastra, la tarjeta se tiñe de la respuesta que va a quedar.
  const horizontal = Math.abs(drag.x) >= Math.abs(drag.y)
  const lean: Direction = horizontal ? (drag.x > 0 ? 'right' : 'left') : drag.y < 0 ? 'up' : 'down'
  const amount = Math.min(1, Math.max(Math.abs(drag.x), Math.abs(drag.y)) / THRESHOLD)
  const tint = flying ? BY_DIRECTION[flying] : amount > 0.25 ? BY_DIRECTION[lean] : null
  const distance = Math.min(1, Math.hypot(drag.x, drag.y) / 200)
  const current = cards[stage]

  return (
    <div className="swipe-backdrop">
      <div ref={screen} className="swipe-screen" role="dialog" aria-modal="true" aria-labelledby="swipe-title" tabIndex={-1}>
        <header className="swipe-head">
          <button type="button" className="round-button" aria-label="Cerrar" onClick={onClose}>
            <Icon name="close" />
          </button>
          {cards.length > 1 && (
            <span className="swipe-steps" aria-label={finished ? 'Completo' : `Paso ${stage + 1} de ${cards.length}`}>
              {cards.map((card, index) => (
                <i key={card.key} className={index === stage ? 'is-current' : index < stage ? 'is-past' : undefined} />
              ))}
            </span>
          )}
          <button type="button" className="pill-button small" aria-expanded={notes} onClick={() => setNotes(true)}>
            Nota
            {(entry?.note?.trim() || dessertEntry?.note?.trim()) && <Icon name="note" size={16} />}
          </button>
        </header>

        <div className="swipe-stack">
          {cards.map((card, index) => {
            const top = index === stage
            const next = index === stage + 1
            const shown = top ? (tint ?? card.status) : card.status
            let transform = 'translateY(1.5rem) scale(0.86)'
            if (index < stage) transform = 'translateY(-120vh)'
            else if (top && flying)
              transform = {
                right: 'translate(130%, 2rem) rotate(24deg)',
                left: 'translate(-130%, 2rem) rotate(-24deg)',
                up: 'translateY(-120vh)',
                down: 'translateY(120vh)',
              }[flying]
            else if (top) transform = `translate(${drag.x}px, ${drag.y}px) rotate(${drag.x / 18}deg)`
            else if (next) transform = `translateY(${0.75 - 0.75 * distance}rem) scale(${0.94 + 0.06 * distance})`
            return (
              <article
                key={card.key}
                className={`swipe-card${shown ? ` is-${shown}` : ''}${top ? '' : ' is-behind'}${top && drag.active ? ' is-dragging' : ''}${top && flying ? ' is-flying' : ''}`}
                style={{ transform, zIndex: top ? 3 : next ? 2 : 1, opacity: index < stage ? 0 : 1 }}
                aria-hidden={!top}
                onPointerDown={top ? onDown : undefined}
                onPointerMove={top ? onMove : undefined}
                onPointerUp={top ? onUp : undefined}
                onPointerCancel={top ? onUp : undefined}
              >
                <p className="swipe-kicker">
                  {card.kicker}
                  {card.status && !(top && tint) && ` · ${statusInfo(card.status).label}`}
                </p>
                <h2 id={top ? 'swipe-title' : undefined} className="swipe-name">
                  {card.name}
                </h2>
                <ul className="swipe-lines">
                  {card.lines.map((line, row) => (
                    <li key={row}>{line}</li>
                  ))}
                </ul>
                <div className="swipe-foot" aria-hidden="true">
                  {top && tint ? (
                    <span className="swipe-stamp">
                      <Icon name={tint} size={30} />
                      {statusInfo(tint).label}
                    </span>
                  ) : (
                    <span className="swipe-hint">
                      <Icon name="right" size={20} />
                      Deslizá para responder
                    </span>
                  )}
                </div>
              </article>
            )
          })}
        </div>

        <div className="swipe-buttons" role="group" aria-label={`Cómo fue ${(current?.name ?? meal.name).toLowerCase()}`}>
          {BUTTONS.map((button) => (
            <button
              key={button.status}
              type="button"
              className={`swipe-button choice-${button.status}`}
              aria-pressed={current?.status === button.status}
              disabled={finished}
              onClick={() => answer(button.direction)}
            >
              <span className="swipe-button-icon" aria-hidden="true">
                <Icon name={button.status} size={24} />
              </span>
              {statusInfo(button.status).label}
              <small aria-hidden="true">{button.arrow}</small>
            </button>
          ))}
        </div>

        <p className="sr-only" aria-live="polite">
          {entry?.status ? `${meal.name}: ${statusInfo(entry.status).label.toLowerCase()}` : ''}
        </p>
      </div>

      {notes && (
        <div className="sheet-backdrop" onClick={() => setNotes(false)}>
          <div
            ref={notesPanel}
            className="sheet meal-notes"
            role="dialog"
            aria-modal="true"
            aria-label={`${meal.name}: plan, contexto y nota`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="sheet-handle" aria-hidden="true" />
            <header className="supplements-sheet-head">
              <h2>{meal.name}</h2>
              <button type="button" className="pill-button small primary" onClick={() => setNotes(false)}>
                Listo
              </button>
            </header>

            <h3 className="drawer-label">Opciones del plan</h3>
            <PlanOptions sections={[...meal.sections, ...(meal.dessert ?? [])]} />

            {meal.kind === 'snack' && otherSnacks > 0 && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={entry?.combined ?? false}
                  onChange={(event) => update((current) => setCombined(current, date, meal.id, event.target.checked))}
                />
                La hice junto con {otherSnacks === 1 ? 'la otra colación' : 'las otras colaciones'}
              </label>
            )}

            <h3 className="drawer-label">
              Contexto <small>opcional</small>
            </h3>
            {CONTEXT_GROUPS.map((group) => (
              <div className="drawer-context" role="group" aria-label={group.label} key={group.id}>
                <span>{group.label}</span>
                <span className="drawer-chips">
                  {group.options.map((option) => (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={entry?.context?.[group.id] === option}
                      onClick={() => update((current) => toggleContext(current, date, meal.id, group.id, option))}
                    >
                      {option}
                    </button>
                  ))}
                </span>
              </div>
            ))}

            <h3 className="drawer-label">Nota</h3>
            <textarea
              value={entry?.note ?? ''}
              onChange={(event) => update((current) => setItem(current, date, meal.id, { note: event.target.value }))}
              placeholder="Algo para recordar…"
              aria-label={`Nota de ${meal.name.toLowerCase()}`}
              rows={2}
              maxLength={500}
            />
            {meal.dessert && (
              <textarea
                value={dessertEntry?.note ?? ''}
                onChange={(event) =>
                  update((current) => setItem(current, date, dessertKey(meal.id), { note: event.target.value }))
                }
                placeholder="Nota del postre…"
                aria-label="Nota del postre"
                rows={1}
                maxLength={500}
              />
            )}
          </div>
        </div>
      )}
    </div>
  )
}
