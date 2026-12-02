import { useRef, useState } from 'react'
import { MealBadge, StatusChoices, useCloseOnBack, useSheetDismiss } from '../components/common'
import { Icon } from '../components/icons'
import { formatDay } from '../domain/dates'
import { formatTime } from '../domain/schedule'
import { addedKey, addedMeals, addMeal, CONTEXT_GROUPS, editMeal, setItem, toggleContext } from '../domain/tracking'
import type { AppData, Status } from '../domain/types'
import type { Update } from '../store/useAppData'

interface Props {
  data: AppData
  update: Update
  date: string
  today: string
  /** Comida agregada a editar; sin valor, la hoja agrega una nueva. */
  mealId?: string
  onRemove: (id: string) => void
  onClose: () => void
}

const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`

const nowTime = () => {
  const now = new Date()
  return formatTime(now.getHours() + now.getMinutes() / 60)
}

/**
 * Agregar (o editar) una comida que no estaba en el plan. No es una nota: entra
 * con su estado y cuenta en el registro y el cumplimiento de ese día.
 */
export function AddedMealSheet({ data, update, date, today, mealId, onRemove, onClose }: Props) {
  useCloseOnBack(onClose)
  const panel = useRef<HTMLDivElement>(null)
  useSheetDismiss(panel, onClose)

  const log = data.days[date]
  const existing = mealId ? addedMeals(log).find((meal) => meal.id === mealId) : undefined
  const entry = existing ? log?.items[addedKey(existing.id)] : undefined
  const [name, setName] = useState(existing?.name ?? '')
  const [time, setTime] = useState(existing?.time ?? (date === today ? nowTime() : ''))
  const [status, setStatus] = useState<Status | undefined>(entry?.status)

  if (mealId && !existing) return null
  const editing = Boolean(existing)

  const changeName = (value: string) => {
    setName(value)
    if (existing && value.trim()) update((current) => editMeal(current, date, existing.id, { name: value }))
  }
  const changeTime = (value: string) => {
    setTime(value)
    if (existing) update((current) => editMeal(current, date, existing.id, { time: value }))
  }
  const choose = (value: Status) => {
    setStatus(value)
    if (existing) update((current) => setItem(current, date, addedKey(existing.id), { status: value }))
  }
  const canAdd = Boolean(name.trim() && status)
  const submit = () => {
    if (!canAdd) return
    update((current) => addMeal(current, date, newId(), { name, time: time || undefined, status: status! }))
    onClose()
  }

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        ref={panel}
        className="sheet added-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="added-title"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-band theme-otra">
          <div className="sheet-handle" aria-hidden="true" />
          <header className="sheet-header">
            <MealBadge theme="otra" />
            <div>
              <h2 id="added-title">{editing ? existing!.name : 'Agregar comida'}</h2>
              <small>{formatDay(date)} · fuera del plan</small>
            </div>
            <button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}>
              <Icon name="close" />
            </button>
          </header>
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            if (editing) onClose()
            else submit()
          }}
        >
          <section className="sheet-section">
            <div className="added-fields">
              <label className="field">
                Qué comiste
                <input
                  value={name}
                  onChange={(event) => changeName(event.target.value)}
                  placeholder="Ej. helado, picada, una fruta"
                  maxLength={60}
                  autoFocus={!editing}
                  required
                />
              </label>
              <label className="field added-time">
                Hora <small>opcional</small>
                <input type="time" value={time} onChange={(event) => changeTime(event.target.value)} />
              </label>
            </div>
          </section>

          <section className="sheet-section" aria-labelledby="added-status">
            <h3 id="added-status" className="sheet-label">
              Respecto del plan
            </h3>
            <div className="sheet-card">
              <StatusChoices variant="grid" label="Cómo fue respecto del plan" value={status} skippable={false} onSelect={choose} />
            </div>
            <p className="hint">
              Cuenta como una comida más del día: suma al registro y al cumplimiento. Si el plan la permitía (una fruta,
              algo libre), marcá "Como el plan".
            </p>
          </section>

          {editing && (
            <>
              <section className="sheet-section" aria-labelledby="added-context">
                <h3 id="added-context" className="sheet-label">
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
                            onClick={() =>
                              update((current) => toggleContext(current, date, addedKey(existing!.id), group.id, option))
                            }
                          >
                            {option}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </section>
              <section className="sheet-section" aria-labelledby="added-note">
                <h3 id="added-note" className="sheet-label">
                  Nota <small>opcional</small>
                </h3>
                <textarea
                  value={entry?.note ?? ''}
                  onChange={(event) => {
                    const note = event.target.value
                    update((current) => setItem(current, date, addedKey(existing!.id), { note }))
                  }}
                  placeholder="Algo para recordar…"
                  aria-labelledby="added-note"
                  rows={2}
                  maxLength={500}
                />
              </section>
              <button type="button" className="link danger" onClick={() => onRemove(existing!.id)}>
                Quitar esta comida
              </button>
            </>
          )}

          <div className="sheet-footer">
            {editing ? (
              <button type="submit" className="button block">
                <Icon name="done" size={18} />
                Listo
              </button>
            ) : (
              <button type="submit" className="button block" disabled={!canAdd}>
                <Icon name="plus" size={18} />
                {name.trim() && !status ? 'Elegí cómo fue' : 'Agregar al día'}
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  )
}
