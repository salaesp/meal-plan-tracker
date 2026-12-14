import { useEffect, useRef, useState } from 'react'
import { PlanOptions, useSheetDismiss, vibrate } from '../components/common'
import { Icon } from '../components/icons'
import { formatDay } from '../domain/dates'
import { sectionHint } from '../domain/parsing'
import { formatTime, orderedMains, snackMeals } from '../domain/schedule'
import {
  CONTEXT_GROUPS,
  dayLog,
  dessertKey,
  planForDate,
  setCombined,
  setItem,
  STATUSES,
  statusInfo,
  toggleContext,
} from '../domain/tracking'
import type { AppData, Status } from '../domain/types'
import type { Update } from '../store/useAppData'

interface Props {
  data: AppData
  update: Update
  date: string
  mealId: string
  onMark: (key: string, status: Status) => void
  onClose: () => void
}

/**
 * Hoja de una comida: sube desde abajo, del tamaño de lo que muestra. Las cuatro respuestas van en
 * una grilla de 2×2; al elegir, la hoja toma ese color y se cierra sola (si la comida tiene postre,
 * cuando los dos están cargados). Plan, contexto y nota quedan plegados debajo.
 */
export function MealSheet({ data, update, date, mealId, onMark, onClose }: Props) {
  const panel = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useSheetDismiss(panel, onClose)
  const [more, setMore] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    panel.current?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') closeRef.current()
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (timer.current) clearTimeout(timer.current)
      document.body.style.overflow = previousOverflow
      previousFocus?.focus()
    }
  }, [])

  const plan = planForDate(data, date)
  const meal = plan.meals.find((entry) => entry.id === mealId)
  if (!meal) return null

  const log = dayLog(data, date)
  const entry = log.items[meal.id]
  const dessertEntry = meal.dessert ? log.items[dessertKey(meal.id)] : undefined
  const otherSnacks = snackMeals(plan).length - 1
  const timed = orderedMains(plan, data.settings?.mealTimes).find((item) => item.meal.id === meal.id)
  const status = entry?.status
  const dessertHint = (meal.dessert ?? []).map(sectionHint).filter(Boolean).join(' + ').toLowerCase()
  const choose = (key: string, value: Status) => {
    vibrate()
    const isDessert = key !== meal.id
    const before = isDessert ? dessertEntry?.status : status
    onMark(key, value)
    // Volver a tocar lo elegido lo desmarca: ahí la hoja queda abierta.
    if (before === value || more) return
    const mainDone = isDessert ? Boolean(status) : true
    const dessertDone = !meal.dessert || (isDessert ? true : Boolean(dessertEntry?.status))
    if (!mainDone || !dessertDone) return
    if (timer.current) clearTimeout(timer.current)
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    timer.current = setTimeout(() => closeRef.current(), reduced ? 150 : 450)
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        ref={panel}
        className={`sheet meal-sheet${status ? ` is-${status}` : ''}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-handle" aria-hidden="true" />
        <header className="meal-sheet-head">
          <div>
            <h2 id="sheet-title">{meal.name}</h2>
            <small>
              {formatDay(date)}
              {timed ? ` · ${formatTime(timed.hour)}` : ''}
            </small>
          </div>
          <button type="button" className="round-button" aria-label="Cerrar" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>

        <div className="meal-options" role="group" aria-label={`Cómo fue ${meal.name.toLowerCase()}`}>
          {STATUSES.map((option) => (
            <button
              key={option.value}
              type="button"
              className={`meal-option choice-${option.value}`}
              aria-pressed={status === option.value}
              onClick={() => choose(meal.id, option.value)}
            >
              <span className="meal-option-icon" aria-hidden="true">
                <Icon name={option.value} size={20} />
              </span>
              <span className="meal-option-label">{option.label}</span>
            </button>
          ))}
        </div>

        {meal.dessert && (
          <div className="meal-dessert" role="group" aria-label="Cómo fue el postre">
            <span className="meal-dessert-label">
              <b>Postre</b>
              {dessertHint && <span> · {dessertHint}</span>}
            </span>
            <span className="meal-dessert-choices">
              {STATUSES.map((option) => (
                <button
                  key={option.value}
                  type="button"
                  className={`dessert-choice choice-${option.value}`}
                  aria-pressed={dessertEntry?.status === option.value}
                  aria-label={`Postre: ${option.label.toLowerCase()}`}
                  onClick={() => choose(dessertKey(meal.id), option.value)}
                >
                  <Icon name={option.value} size={18} />
                </button>
              ))}
            </span>
          </div>
        )}

        <details className="meal-more" open={more} onToggle={(event) => setMore(event.currentTarget.open)}>
          <summary>
            <span>
              Tu plan, contexto y nota
              {(entry?.note?.trim() || dessertEntry?.note?.trim()) && (
                <>
                  <Icon name="note" size={16} />
                  <span className="sr-only"> (con nota)</span>
                </>
              )}
            </span>
            <Icon name="right" size={20} />
          </summary>
          <div className="meal-more-body">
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
        </details>

        <p className="sr-only" aria-live="polite">
          {status ? `${meal.name}: ${statusInfo(status).label.toLowerCase()}` : ''}
        </p>
      </div>
    </div>
  )
}
