import { DateNav, ProgressRing } from '../components/common'
import { Icon, StatusIcon } from '../components/icons'
import { addDays, formatDay, formatRange, weekDates, weekdayInitial } from '../domain/dates'
import { STATUSES, statusInfo, weekInsight, weekRows, weekScore } from '../domain/tracking'
import { trainingGoal } from '../domain/summary'
import type { AppData } from '../domain/types'

export function WeekScreen({ data, date, today }: { data: AppData; date: string; today: string }) {
  const dates = weekDates(date)
  const rows = weekRows(data, dates)
  // Los días futuros no cuentan.
  const pastRows = weekRows(data, dates.filter((day) => day <= today))
  const total = weekScore(pastRows)
  const insight = weekInsight(pastRows)
  const next = addDays(dates[0]!, 7)
  const count = dates.filter((day) => data.days[day]?.trained).length
  const goal = trainingGoal(data)

  return (
    <>
      <DateNav
        unit="Semana"
        eyebrow={
          <>
            {dates.includes(today) ? 'Esta semana' : 'Semana'}
            <span className="day-count">
              <ProgressRing value={total.total ? total.logged / total.total : 0} />
              {total.logged}/{total.total}
              <span className="sr-only"> registradas</span>
            </span>
          </>
        }
        title={formatRange(dates[0]!, dates[6]!)}
        previous={`#/semana/${addDays(dates[0]!, -7)}`}
        next={next <= today ? `#/semana/${next}` : null}
      />

      {/* Los totales hacen también de referencia de los íconos de la tabla. */}
      <ul className="overview">
        {STATUSES.map((status) => (
          <li key={status.value}>
            <StatusIcon status={status.value} size={22} />
            <b>{total.counts[status.value]}</b>
            <span>{status.label}</span>
          </li>
        ))}
      </ul>
      {insight && <p className="insight">{insight}</p>}

      <div className="week-wrapper">
        <table className="week">
          <thead>
            <tr>
              <th scope="col">Comida</th>
              {dates.map((day) => (
                <th scope="col" key={day} className={day === today ? 'today' : undefined}>
                  {day <= today ? (
                    <a href={`#/dia/${day}`} aria-label={formatDay(day)} aria-current={day === today ? 'date' : undefined}>
                      {weekdayInitial(day)}
                    </a>
                  ) : (
                    <span className="future">{weekdayInitial(day)}</span>
                  )}
                </th>
              ))}
              <th scope="col" title="Como el plan / registradas que cuentan">
                <Icon name="done" size={16} />
                <span className="sr-only">Como el plan</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const score = pastRows.find((entry) => entry.key === row.key)?.score
              return (
                <tr key={row.key} className={row.isDessert ? 'dessert' : undefined}>
                  <th scope="row" title={row.label}>
                    {row.isDessert ? <span aria-label={row.label}>Postre</span> : row.label}
                  </th>
                  {row.isAdded
                    ? row.entries.map((entries, index) => (
                        <td key={dates[index]} className={dates[index] === today ? 'today' : undefined}>
                          <span
                            className="cell added-cell"
                            role="img"
                            aria-label={
                              entries.length
                                ? entries.map((entry) => (entry.status ? statusInfo(entry.status).label : 'Sin registrar')).join(', ')
                                : 'Ninguna'
                            }
                          >
                            {entries.map((entry, position) =>
                              entry.status ? (
                                <StatusIcon key={position} status={entry.status} size={entries.length > 1 ? 14 : 24} />
                              ) : null,
                            )}
                          </span>
                        </td>
                      ))
                    : row.cells.map((cell, index) => {
                    const status = cell?.status ? statusInfo(cell.status) : null
                    return (
                      <td key={dates[index]} className={dates[index] === today ? 'today' : undefined}>
                        <span
                          className={`cell ${cell && !status && dates[index]! <= today ? 'empty' : ''}`}
                          role="img"
                          aria-label={status?.label ?? (cell ? 'Sin registrar' : 'No aplica')}
                        >
                          {status && <StatusIcon status={status.value} size={24} />}
                        </span>
                      </td>
                    )
                  })}
                  <td className="count">{score?.marked ? `${score.counts.done}/${score.marked}` : '—'}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <p className="hint">Un círculo vacío es una comida sin registrar. Eso y "No la comí" no entran en el cumplimiento.</p>

      <section className="training-strip" aria-label="Entrenamientos de la semana">
        <div className="training-strip-count">
          <b>{goal ? `${count}/${goal}` : count}</b>
          <span>{count === 1 ? 'entreno' : 'entrenos'}</span>
        </div>
        <ol className="training-strip-days">
          {dates.map((day) => {
            const on = Boolean(data.days[day]?.trained)
            return (
              <li key={day} className={on ? 'on' : undefined} aria-label={`${formatDay(day)}: ${on ? 'entrenaste' : 'no entrenaste'}`}>
                <i aria-hidden="true">{on && <Icon name="done" size={12} />}</i>
                <span aria-hidden="true">{weekdayInitial(day)}</span>
              </li>
            )
          })}
        </ol>
      </section>
    </>
  )
}
