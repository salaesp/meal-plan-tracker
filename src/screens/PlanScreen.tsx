import { useState } from 'react'
import type { Account } from '../auth/AuthGate'
import { SectionList } from '../components/common'
import { Icon } from '../components/icons'
import { ImportForm } from '../components/ImportForm'
import { MealTimesFields } from '../components/MealTimesFields'
import { formatTime, orderedMains } from '../domain/schedule'
import { activatePlan, activePlanId, deletePlan, otherPlans, setMealTime } from '../domain/tracking'
import type { AppData } from '../domain/types'
import type { Update } from '../store/useAppData'
import type { PlanImport } from '../store/usePlanImport'

interface Props {
  account: Account
  data: AppData
  update: Update
  today: string
  importer: PlanImport
}

export function PlanScreen({ account, data, update, today, importer }: Props) {
  const [accountError, setAccountError] = useState('')
  /** Plan cuyo borrado se está confirmando. */
  const [confirming, setConfirming] = useState<string | null>(null)
  const signOut = async () => setAccountError((await account.signOut()) ?? '')
  const activeId = activePlanId(data)
  const active = data.plans.find((plan) => plan.id === activeId)!
  const others = otherPlans(data)
  // Cargar un plan nuevo es ocasional: queda plegado salvo que haya una carga en curso o un error.
  const [importOpen] = useState(() => importer.startedAt !== null || Boolean(importer.error) || importer.expired)

  const hours = new Map(orderedMains(active, data.settings?.mealTimes).map((entry) => [entry.meal.id, entry.hour]))

  const edit = () => {
    if (importer.draft?.sourceText && !window.confirm('Tenés un plan sin revisar. ¿Descartarlo y editar el actual?')) return
    importer.setDraft({ plan: active, sourceText: '' })
    window.location.hash = '#/revisar'
  }

  return (
    <>
      <header className="screen-head">
        <div>
          <p className="screen-kicker">{active.name}</p>
          <h1>Plan</h1>
        </div>
        <button type="button" className="pill-button small" onClick={edit}>
          Editar
        </button>
      </header>

      {/* Sin color por comida: el color queda solo para lo que elegiste al cargar. */}
      <div className="plan-meals">
        {active.meals.map((meal) => {
          const hour = hours.get(meal.id)
          return (
            <details className="plan-meal" key={meal.id}>
              <summary>
                <span className="plan-meal-name">{meal.name}</span>
                <span className="plan-meal-time">{hour === undefined ? 'Libre' : formatTime(hour)}</span>
                <Icon name="right" size={18} />
              </summary>
              <div className="plan-meal-body">
                <SectionList sections={meal.sections} />
                {meal.dessert && <SectionList sections={meal.dessert} />}
              </div>
            </details>
          )
        })}
      </div>

      {/* Lo que se consulta de vez en cuando, en una sola tarjeta de filas plegables. */}
      <div className="plan-more">
        {active.notes.length > 0 && (
          <details>
            <summary>Indicaciones generales</summary>
            <div className="plan-more-body">
              <SectionList sections={active.notes} />
            </div>
          </details>
        )}
        <details>
          <summary>Horarios de comidas</summary>
          <div className="plan-more-body">
            <MealTimesFields
              plan={active}
              times={data.settings?.mealTimes ?? {}}
              onChange={(mealId, time) => update((current) => setMealTime(current, mealId, time))}
            />
          </div>
        </details>
        <details open={importOpen}>
          <summary>Cargar plan nuevo</summary>
          <div className="plan-more-body">
            <ImportForm importer={importer} onExpired={signOut} />
            {accountError && (
              <p className="notice error" role="alert">
                {accountError}
              </p>
            )}
          </div>
        </details>
      </div>

      {others.length > 0 && (
        <section className="card">
          <h2>Otros planes</h2>
          <ul className="extras other-plans">
            {others.map((plan) =>
              confirming === plan.id ? (
                <li key={plan.id} className="confirm-delete" role="group" aria-label={`Borrar ${plan.name}`}>
                  <span>
                    ¿Borrar <strong>{plan.name}</strong>? No se puede deshacer. Los días que ya registraste con este
                    plan se mantienen.
                  </span>
                  <span className="confirm-actions">
                    <button type="button" className="link" onClick={() => setConfirming(null)}>
                      Cancelar
                    </button>
                    <button
                      type="button"
                      className="link danger"
                      onClick={() => {
                        update((current) => deletePlan(current, plan.id))
                        setConfirming(null)
                      }}
                    >
                      Sí, borrar
                    </button>
                  </span>
                </li>
              ) : (
                <li key={plan.id}>
                  <span>{plan.name}</span>
                  <span className="confirm-actions">
                    <button
                      type="button"
                      className="link"
                      onClick={() => update((current) => activatePlan(current, plan, today))}
                    >
                      Activar desde hoy
                    </button>
                    <button
                      type="button"
                      className="link danger"
                      aria-label={`Borrar ${plan.name}`}
                      onClick={() => setConfirming(plan.id)}
                    >
                      Borrar
                    </button>
                  </span>
                </li>
              ),
            )}
          </ul>
        </section>
      )}
    </>
  )
}
