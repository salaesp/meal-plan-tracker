import { useState } from 'react'
import { vibrate } from '../components/common'
import { Icon } from '../components/icons'
import { mealParts, PART_STATES, statusFromParts } from '../domain/parts'
import { sectionHint } from '../domain/parsing'
import { statusInfo } from '../domain/tracking'
import type { Meal, PartLog, PartState } from '../domain/types'

/**
 * "¿Qué comiste?": cada parte de la comida, igual, parecida o no. Se guarda todo junto;
 * lo que no se marca queda como que no se comió.
 */
export function PartsEditor(props: {
  meal: Meal
  parts?: Record<string, PartLog>
  onSave: (parts: Record<string, PartLog>) => void
  onCancel: () => void
  /** Borra la marca de la comida; solo si ya tenía una. */
  onClear?: () => void
}) {
  const { meal } = props
  const [parts, setParts] = useState<Record<string, PartLog>>(props.parts ?? {})
  const choose = (key: string, state: PartState) => {
    vibrate()
    setParts((current) => {
      const { [key]: before, ...rest } = current
      return before?.state === state ? rest : { ...rest, [key]: { ...before, state } }
    })
  }
  return (
    <section className="now-card parts-editor" aria-label={`Qué comiste en ${meal.name.toLowerCase()}`}>
      <header className="parts-head">
        <div>
          <p className="now-kicker">{meal.name}</p>
          <h2 className="now-name">¿Qué comiste?</h2>
        </div>
        <button type="button" className="round-button small" aria-label="Cancelar" onClick={props.onCancel}>
          <Icon name="close" size={20} />
        </button>
      </header>
      <div className="parts-legend" aria-hidden="true">
        {PART_STATES.map((state) => (
          <span key={state.value}>{state.label}</span>
        ))}
      </div>
      <ul className="parts-list">
        {mealParts(meal).map((part) => {
          const entry = parts[part.key]
          return (
            <li key={part.key}>
              <div className="part-row" role="group" aria-label={part.label}>
                <span className="part-name">
                  {part.label}
                  <small>{sectionHint(part.section)}</small>
                </span>
                {PART_STATES.map((state) => (
                  <button
                    key={state.value}
                    type="button"
                    className={`part-choice choice-${state.status}`}
                    aria-label={state.value === 'none' ? 'No lo comí' : state.label}
                    aria-pressed={entry?.state === state.value}
                    onClick={() => choose(part.key, state.value)}
                  >
                    <Icon name={state.status} size={22} />
                  </button>
                ))}
              </div>
              {entry?.state === 'similar' && (
                <input
                  className="part-text"
                  value={entry.text ?? ''}
                  onChange={(event) => {
                    const text = event.target.value
                    setParts((current) => ({ ...current, [part.key]: { ...current[part.key], state: 'similar', text } }))
                  }}
                  placeholder="¿Qué comiste? (opcional)"
                  aria-label={`Qué comiste de ${part.label.toLowerCase()}`}
                  maxLength={80}
                />
              )}
            </li>
          )
        })}
      </ul>
      <p className="parts-hint">Lo que no marques queda como que no lo comiste.</p>
      <button type="button" className="pill-button primary parts-save" onClick={() => props.onSave(parts)}>
        Guardar · {statusInfo(statusFromParts(meal, parts)).label}
      </button>
      {props.onClear && (
        <button type="button" className="link danger parts-clear" onClick={props.onClear}>
          Borrar la marca
        </button>
      )}
    </section>
  )
}
