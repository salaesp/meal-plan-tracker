import { useEffect, useState } from 'react'
import { Icon } from '../components/icons'
import { addDays, formatDay, formatRange, weekDates, weekdayInitial } from '../domain/dates'
import { trainingGoal } from '../domain/summary'
import { planForDate, scoreEntries, STATUSES, weekInsight, weekRows, weekScore, type Score } from '../domain/tracking'
import type { AppData, Status } from '../domain/types'

const percent = (ratio: number | null) => (ratio === null ? null : Math.round(ratio * 100))

/** Sube de 0 al valor al aparecer. */
function useCountUp(target: number) {
  const [value, setValue] = useState(0)
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setValue(target)
      return
    }
    const start = performance.now()
    let frame = 0
    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / 700)
      setValue(Math.round(target * (1 - (1 - progress) ** 3)))
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [target])
  return value
}

/** Barras que crecen un instante después de aparecer. */
function useGrown() {
  const [grown, setGrown] = useState(false)
  useEffect(() => {
    const frame = requestAnimationFrame(() => setGrown(true))
    return () => cancelAnimationFrame(frame)
  }, [])
  return grown
}

/** Cada estado como parte de lo registrado (alto de cada tramo de la barra). */
const share = (score: Score, status: Status) => (score.logged ? score.counts[status] / score.logged : 0)

export function WeekScreen(props: { data: AppData; date: string; today: string; onShare: () => void }) {
  const { data, date, today } = props
  const dates = weekDates(date)
  const past = dates.filter((day) => day <= today)
  // Los días futuros no cuentan.
  const pastRows = weekRows(data, past)
  const total = weekScore(pastRows)
  const insight = weekInsight(pastRows)
  const rows = weekRows(data, dates)
  const days = dates.map((day, index) => ({ day, score: scoreEntries(rows.flatMap((row) => row.entries[index]!)) }))
  const next = addDays(dates[0]!, 7)
  const trained = dates.filter((day) => data.days[day]?.trained).length
  const goal = trainingGoal(data)
  const waterDays = past.filter((day) => planForDate(data, day).waterLiters > 0)
  const waterAverage = waterDays.length
    ? waterDays.reduce((sum, day) => sum + (data.days[day]?.waterMl ?? 0), 0) / waterDays.length / 1000
    : null
  const ratio = percent(total.ratio)
  const shown = useCountUp(ratio ?? 0)
  const grown = useGrown()

  return (
    <>
      <header className="screen-head">
        <div>
          <p className="screen-kicker">{dates.includes(today) ? 'Esta semana' : formatRange(dates[0]!, dates[6]!)}</p>
          <h1>Semana</h1>
        </div>
        <div className="screen-head-actions">
          <a className="round-button" href={`#/semana/${addDays(dates[0]!, -7)}`} aria-label="Semana anterior">
            <Icon name="left" />
          </a>
          {next <= today ? (
            <a className="round-button" href={`#/semana/${next}`} aria-label="Semana siguiente">
              <Icon name="right" />
            </a>
          ) : (
            <span className="round-button disabled" aria-hidden="true">
              <Icon name="right" />
            </span>
          )}
        </div>
      </header>

      <section className={ratio === null ? 'week-hero is-empty' : 'week-hero'} aria-label="Según el plan">
        <p className="week-hero-kicker">Según el plan · {formatRange(dates[0]!, dates[6]!)}</p>
        {ratio === null ? (
          <p className="week-hero-sub">
            {dates.includes(today) ? 'Todavía no registraste comidas esta semana.' : 'No registraste comidas esa semana.'}
          </p>
        ) : (
          <>
            <p className="week-hero-value" aria-label={`${ratio}%`}>
              {shown}
              <small>%</small>
            </p>
            <p className="week-hero-sub">
              {total.counts.done} de {total.logged} {total.logged === 1 ? 'comida registrada' : 'comidas registradas'}{' '}
              {total.counts.done === 1 ? 'fue' : 'fueron'} como el plan.
              {total.counts.partial > 0 && ' Las parecidas suman la mitad.'}
            </p>
          </>
        )}
      </section>

      <section className="week-days" aria-labelledby="week-days-title">
        <h2 id="week-days-title">Día por día</h2>
        <ol className="week-bars">
          {days.map(({ day, score }) => {
            const value = percent(score.ratio)
            const content = (
              <>
                <span className="week-bar-value">{value === null ? '' : `${value}%`}</span>
                <span className="week-bar" aria-hidden="true">
                  {STATUSES.map((status) => (
                    <i
                      key={status.value}
                      className={`is-${status.value}`}
                      style={{ height: `${grown ? share(score, status.value) * 100 : 0}%` }}
                    />
                  ))}
                </span>
                <span className="week-bar-day">{weekdayInitial(day)}</span>
              </>
            )
            const label = `${formatDay(day)}: ${value === null ? 'sin registro' : `${value}% según el plan`}`
            const className = `week-col${day === today ? ' is-today' : ''}${day > today ? ' is-future' : ''}${value === null ? ' is-empty' : ''}`
            return (
              <li key={day} className={className}>
                {day <= today ? (
                  <a href={`#/dia/${day}`} aria-label={label}>
                    {content}
                  </a>
                ) : (
                  <span aria-label={`${formatDay(day)}: todavía no llegó`}>{content}</span>
                )}
              </li>
            )
          })}
        </ol>
        <ul className="week-legend">
          {STATUSES.map((status) => (
            <li key={status.value}>
              <i className={`is-${status.value}`} aria-hidden="true" />
              <span>{status.label}</span>
              <b>{total.counts[status.value]}</b>
              <small>{total.logged ? `${Math.round(share(total, status.value) * 100)}%` : ''}</small>
            </li>
          ))}
        </ul>
        {insight && <p className="week-insight">{insight}</p>}
      </section>

      <div className="tile-pair week-tiles">
        <section className="tile" aria-label="Entrenamientos de la semana">
          <span className="tile-label">Entrenos</span>
          <span className="tile-value">
            {trained}
            {goal > 0 && <small> de {goal}</small>}
          </span>
          <ol className="training-dots">
            {dates.map((day) => {
              const on = Boolean(data.days[day]?.trained)
              return (
                <li key={day} className={on ? 'on' : undefined} aria-label={`${formatDay(day)}: ${on ? 'entrenaste' : 'no entrenaste'}`}>
                  <span aria-hidden="true">{weekdayInitial(day)}</span>
                </li>
              )
            })}
          </ol>
        </section>
        {waterAverage !== null && (
          <section className="tile" aria-label="Agua">
            <span className="tile-label">Agua por día</span>
            <span className="tile-value">
              {waterAverage.toLocaleString('es-AR', { maximumFractionDigits: 1 })}
              <small> L</small>
            </span>
            <span className="tile-foot">
              en promedio, de {planForDate(data, past.at(-1)!).waterLiters.toLocaleString('es-AR')} L
            </span>
          </section>
        )}
      </div>

      <button type="button" className="pill-button" onClick={props.onShare}>
        <Icon name="share" size={18} />
        Compartir con tu nutricionista
      </button>
    </>
  )
}
