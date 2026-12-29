import { useRef } from 'react'
import { useCloseOnBack, useSheetDismiss, vibrate } from '../components/common'
import { Icon } from '../components/icons'
import { compensationIdeas, missingParts, toggleIdea, toggleMakeupDone, type MissingPart } from '../domain/compensate'
import { eatenText } from '../domain/parts'
import { dayLog, planForDate } from '../domain/tracking'
import type { AppData, Meal } from '../domain/types'
import type { Update } from '../store/useAppData'

/** "el desayuno", "la cena", "la colación 1". */
const withArticle = (meal: Meal) => {
  const name = meal.name.toLocaleLowerCase('es')
  return `${/^(merienda|cena|colaci|media|comida|once)/.test(name) ? 'la' : 'el'} ${name}`
}

function title(missing: MissingPart[]): string {
  if (!missing.every((entry) => entry.makeup?.done)) return 'Para compensar hoy'
  return missing.every((entry) => entry.makeup!.covers === 'all') ? '¡Compensado!' : 'Compensaste una parte'
}

/** Lo que faltó en las comidas desglosadas de hoy y cómo se va a compensar. */
export function CompensateCard(props: { data: AppData; date: string; update: Update; onIdeas: (mealId: string) => void }) {
  const { data, date, update } = props
  const plan = planForDate(data, date)
  const log = dayLog(data, date)
  const missing = missingParts(plan, log)
  if (!missing.length) return null
  const meals = [...new Set(missing.map((entry) => entry.meal))]
  const available = new Set(
    meals.flatMap((meal) =>
      compensationIdeas(plan, log, meal.id, data.settings?.mealTimes).flatMap((group) =>
        group.ideas.flatMap((idea) => Object.keys(idea.covers).map((key) => `${meal.id}:${key}`)),
      ),
    ),
  )
  return (
    <section className="compensate-card" aria-labelledby={`compensar-${date}`}>
      <h2 id={`compensar-${date}`}>{title(missing)}</h2>
      {meals.map((meal) => {
        const eaten = eatenText(meal, log.items[meal.id]!.parts!)
        return (
          <div key={meal.id}>
            <p className="compensate-eaten">{`En ${withArticle(meal)} ${eaten ? `comiste: ${eaten}` : 'no comiste nada'}`}</p>
            <ul>
              {missing
                .filter((entry) => entry.meal.id === meal.id)
                .map(({ part, makeup }) => {
                  const where = makeup && plan.meals.find((entry) => entry.id === makeup.mealId)
                  const canChange = available.has(`${meal.id}:${part.key}`)
                  return (
                    <li key={part.key}>
                      <span className="compensate-part">
                        {part.label}
                        <small>
                          {makeup
                            ? `${makeup.text}${where ? ` · ${where.name.toLocaleLowerCase('es')}` : ''}`
                            : canChange
                              ? `Faltó en ${withArticle(meal)}`
                              : 'Hoy ya no queda dónde sumarlo'}
                        </small>
                        {makeup && !makeup.done && canChange && (
                          <button type="button" className="link" onClick={() => props.onIdeas(meal.id)}>
                            Cambiar
                          </button>
                        )}
                      </span>
                      {makeup ? (
                        <button
                          type="button"
                          className={`pill-button small compensate-done${makeup.done ? ' is-done' : ''}`}
                          aria-pressed={Boolean(makeup.done)}
                          aria-label={`${makeup.done ? 'Hecho' : 'Ya lo comí'}: ${makeup.text}`}
                          onClick={() => {
                            vibrate()
                            update((current) => toggleMakeupDone(current, date, meal.id, part.key))
                          }}
                        >
                          {makeup.done && <Icon name="done" size={16} />}
                          {makeup.done ? 'Hecho' : 'Ya lo comí'}
                        </button>
                      ) : (
                        canChange && (
                          <button
                            type="button"
                            className="pill-button small"
                            aria-label={`Ver ideas para ${part.label.toLowerCase()}`}
                            onClick={() => props.onIdeas(meal.id)}
                          >
                            Ver ideas
                          </button>
                        )
                      )}
                    </li>
                  )
                })}
            </ul>
          </div>
        )
      })}
    </section>
  )
}

/** Opciones del plan para compensar lo que faltó en una comida. */
export function IdeasSheet(props: { data: AppData; date: string; mealId: string; update: Update; onClose: () => void }) {
  const { data, date, mealId, update, onClose } = props
  useCloseOnBack(onClose)
  const panel = useRef<HTMLDivElement>(null)
  useSheetDismiss(panel, onClose)
  const plan = planForDate(data, date)
  const log = dayLog(data, date)
  const parts = log.items[mealId]?.parts ?? {}
  const groups = compensationIdeas(plan, log, mealId, data.settings?.mealTimes)
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        ref={panel}
        className="sheet ideas-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="ideas-title"
        tabIndex={-1}
        onClick={(event) => event.stopPropagation()}
      >
        <div className="sheet-handle" aria-hidden="true" />
        <h2 id="ideas-title">Durante el día podés compensar con…</h2>
        <p className="hint">Todas son opciones de tu plan. Elegí una por cada cosa.</p>
        {groups.map((group) => (
          <section key={group.title}>
            <h3>{group.title}</h3>
            {group.ideas.map((idea) => {
              const keys = Object.keys(idea.covers)
              const chosen = keys.every((key) => parts[key]?.makeup?.id === idea.id)
              const all = keys.every((key) => idea.covers[key] === 'all')
              return (
                <button
                  key={idea.id}
                  type="button"
                  className="idea"
                  aria-pressed={chosen}
                  onClick={() => {
                    vibrate()
                    update((current) => toggleIdea(current, date, mealId, idea))
                  }}
                >
                  <span>
                    {idea.text}
                    <small>
                      En {withArticle(idea.meal)} · {all ? 'cubre todo' : 'cubre una parte'}
                    </small>
                  </span>
                  <i aria-hidden="true">{chosen && <Icon name="done" size={18} />}</i>
                </button>
              )
            })}
          </section>
        ))}
        <button type="button" className="pill-button primary parts-save" onClick={onClose}>
          Listo
        </button>
      </div>
    </div>
  )
}
