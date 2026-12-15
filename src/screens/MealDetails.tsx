import { PlanOptions } from '../components/common'
import { snackMeals } from '../domain/schedule'
import { CONTEXT_GROUPS, dayLog, dessertKey, planForDate, setCombined, setItem, toggleContext } from '../domain/tracking'
import type { AppData, Meal } from '../domain/types'
import type { Update } from '../store/useAppData'

/**
 * Opciones del plan, contexto y nota de una comida. En el celu va en la hoja "Nota" del detalle;
 * en la web, a la vista debajo de la comida elegida.
 */
export function MealDetails(props: { data: AppData; update: Update; date: string; meal: Meal }) {
  const { data, update, date, meal } = props
  const log = dayLog(data, date)
  const entry = log.items[meal.id]
  const dessertEntry = meal.dessert ? log.items[dessertKey(meal.id)] : undefined
  const otherSnacks = snackMeals(planForDate(data, date)).length - 1
  return (
    <div className="meal-details">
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
  )
}
