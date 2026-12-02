import { useState } from 'react'
import { addMonths, monthTitle, parseISODate, toISODate } from '../domain/dates'
import { Icon } from './icons'

const WEEKDAYS = ['L', 'M', 'M', 'J', 'V', 'S', 'D']

interface Props {
  from: string
  to: string
  /** Último día que se puede elegir (hoy). */
  max: string
  /** Mes que se muestra al abrir (cualquier día de ese mes). */
  initialMonth: string
  onChange: (from: string, to: string) => void
}

/**
 * Calendario de un mes para elegir un rango: el primer toque fija el inicio y el rango llega
 * hasta `max`; el segundo, si es posterior, fija el último día.
 */
export function RangeCalendar({ from, to, max, initialMonth, onChange }: Props) {
  const [month, setMonth] = useState(initialMonth.slice(0, 8) + '01')
  const [pickingEnd, setPickingEnd] = useState(false)

  const first = parseISODate(month)
  const lead = (first.getDay() + 6) % 7
  const length = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  const days = Array.from({ length }, (_, index) => toISODate(new Date(first.getFullYear(), first.getMonth(), index + 1)))
  const lastMonth = max.slice(0, 8) + '01'

  const pick = (day: string) => {
    if (!pickingEnd || day < from) {
      onChange(day, max)
      setPickingEnd(true)
    } else {
      onChange(from, day)
      setPickingEnd(false)
    }
  }

  return (
    <div className="range-calendar">
      <div className="range-calendar-head">
        <button type="button" className="icon-button" aria-label="Mes anterior" onClick={() => setMonth(addMonths(month, -1))}>
          <Icon name="left" size={18} />
        </button>
        <span aria-live="polite">{monthTitle(month)}</span>
        <button
          type="button"
          className="icon-button"
          aria-label="Mes siguiente"
          disabled={month >= lastMonth}
          onClick={() => setMonth(addMonths(month, 1))}
        >
          <Icon name="right" size={18} />
        </button>
      </div>
      <div className="range-calendar-grid">
        {WEEKDAYS.map((weekday, index) => (
          <span key={index} className="range-calendar-weekday" aria-hidden="true">
            {weekday}
          </span>
        ))}
        {lead > 0 && <span style={{ gridColumn: `span ${lead}` }} />}
        {days.map((day) => {
          const inside = day >= from && day <= to
          const classes = [
            inside && 'in',
            day === from && 'start',
            day === to && 'end',
            day === max && 'today',
          ].filter(Boolean)
          return (
            <button
              key={day}
              type="button"
              className={classes.join(' ')}
              disabled={day > max}
              aria-pressed={inside}
              aria-label={parseISODate(day).toLocaleDateString('es', { day: 'numeric', month: 'long' })}
              onClick={() => pick(day)}
            >
              {Number(day.slice(8))}
            </button>
          )
        })}
      </div>
      <p className="hint">{pickingEnd ? 'Termina hoy. Si querés otro último día, tocalo.' : 'Tocá el primer día del período.'}</p>
    </div>
  )
}
