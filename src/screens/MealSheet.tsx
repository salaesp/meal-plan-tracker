import { useEffect, useRef, useState, type ReactNode } from 'react'
import { MealBadge, PlanOptions, StatusChoices, useSheetDismiss } from '../components/common'
import { Icon } from '../components/icons'
import { formatDay } from '../domain/dates'
import { mealTheme } from '../domain/mealTheme'
import { snackMeals } from '../domain/schedule'
import { CONTEXT_GROUPS, dayLog, dessertKey, planForDate, setCombined, setItem, toggleContext } from '../domain/tracking'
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

export function MealSheet({ data, update, date, mealId, onMark, onClose }: Props) {
  const panel = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useSheetDismiss(panel, onClose)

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
      document.body.style.overflow = previousOverflow
      previousFocus?.focus()
    }
  }, [])

  const plan = planForDate(data, date)
  const meal = plan.meals.find((entry) => entry.id === mealId)
  if (!meal) return null

  const log = dayLog(data, date)
  const entry = log.items[meal.id]
  const otherSnacks = snackMeals(plan).length - 1

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        ref={panel}
        className="sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="sheet-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className={`sheet-band theme-${mealTheme(meal)}`}>
          <div className="sheet-handle" aria-hidden="true" />
          <header className="sheet-header">
            <MealBadge theme={mealTheme(meal)} />
            <div>
              <h2 id="sheet-title">{meal.name}</h2>
              <small>{formatDay(date)}</small>
            </div>
            <button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}>
              <Icon name="close" />
            </button>
          </header>
        </div>

        <section className="sheet-section" aria-labelledby="sheet-status">
          <h3 id="sheet-status" className="sheet-label">
            Cómo fue
          </h3>
          <div className="sheet-card">
            <StatusRow
              label={meal.name}
              noteLabel={`Nota de ${meal.name.toLowerCase()}`}
              note={entry?.note ?? ''}
              onNote={(note) => update((current) => setItem(current, date, meal.id, { note }))}
            >
              <StatusChoices
                variant="grid"
                label={`Cómo fue ${meal.name}`}
                value={entry?.status}
                onSelect={(s) => onMark(meal.id, s)}
              />
            </StatusRow>
            {meal.dessert && (
              <StatusRow
                label="Postre"
                noteLabel="Nota del postre"
                note={log.items[dessertKey(meal.id)]?.note ?? ''}
                onNote={(note) => update((current) => setItem(current, date, dessertKey(meal.id), { note }))}
              >
                <StatusChoices
                  variant="compact"
                  label="Cómo fue el postre"
                  value={log.items[dessertKey(meal.id)]?.status}
                  onSelect={(s) => onMark(dessertKey(meal.id), s)}
                />
              </StatusRow>
            )}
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
          </div>
        </section>

        <section className="sheet-section" aria-labelledby="sheet-context">
          <h3 id="sheet-context" className="sheet-label">
            Contexto <small>opcional</small>
          </h3>
          <div className="sheet-card context-card">
            {CONTEXT_GROUPS.map((group) => (
              <div className="context-row" role="group" aria-label={group.label} key={group.id}>
                <span>{group.label}</span>
                <div className="segmented">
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
                </div>
              </div>
            ))}
          </div>
        </section>

        <section className="sheet-section" aria-labelledby="sheet-plan">
          <h3 id="sheet-plan" className="sheet-label">
            Opciones del plan
          </h3>
          <div className="sheet-card plan-card">
            <PlanOptions sections={[...meal.sections, ...(meal.dessert ?? [])]} />
          </div>
        </section>

        <div className="sheet-footer">
          <button type="button" className="button block" onClick={onClose}>
            <Icon name="done" size={18} />
            Listo
          </button>
        </div>
      </div>
    </div>
  )
}

/** Fila de estado con su nota: la caja aparece al tocar "Nota" o si ya hay texto. */
function StatusRow(props: {
  label: string
  noteLabel: string
  note: string
  onNote: (note: string) => void
  children: ReactNode
}) {
  const [open, setOpen] = useState(() => props.note.trim() !== '')
  const field = useRef<HTMLTextAreaElement>(null)
  const hasNote = props.note.trim() !== ''

  return (
    <div className="status-row">
      <div className="status-row-head">
        <span className="sheet-row-label">{props.label}</span>
        <button
          type="button"
          className={hasNote ? 'note-toggle has-note' : 'note-toggle'}
          aria-expanded={open}
          aria-label={open ? `Ocultar ${props.noteLabel.toLowerCase()}` : `Agregar ${props.noteLabel.toLowerCase()}`}
          onClick={() => {
            if (open && hasNote) {
              field.current?.focus()
              return
            }
            setOpen(!open)
            if (!open) requestAnimationFrame(() => field.current?.focus())
          }}
        >
          <Icon name="note" size={16} />
          Nota
        </button>
      </div>
      {props.children}
      {open && (
        <textarea
          ref={field}
          value={props.note}
          onChange={(event) => props.onNote(event.target.value)}
          placeholder="Algo para recordar…"
          aria-label={props.noteLabel}
          rows={1}
          maxLength={500}
        />
      )}
    </div>
  )
}
