import { useEffect, useMemo, useRef, useState } from 'react'
import { useCloseOnBack, useSheetDismiss, type Notify } from '../components/common'
import { Icon } from '../components/icons'
import { summaryCardImage } from '../components/summaryCard'
import { RangeCalendar } from '../components/RangeCalendar'
import { addDays, addMonths, dayAndMonth, daysBetween, lastSpanStart, monthName, weekDates, type SpanUnit } from '../domain/dates'
import { periodDates, periodSummary } from '../domain/summary'
import { weekSummary } from '../domain/tracking'
import type { AppData } from '../domain/types'

type Mode = 'last' | 'dates'

const MAX_AMOUNT = 99
const UNITS: { value: SpanUnit; label: string; one: string; prefix: [string, string] }[] = [
  { value: 'days', label: 'días', one: 'día', prefix: ['Último', 'Últimos'] },
  { value: 'weeks', label: 'semanas', one: 'semana', prefix: ['Última', 'Últimas'] },
  { value: 'months', label: 'meses', one: 'mes', prefix: ['Último', 'Últimos'] },
]

interface Props {
  data: AppData
  /** Lunes a domingo de la semana que se estaba mirando. */
  week: string[]
  today: string
  notify: Notify
  onClose: () => void
}

/** Elegir el período y compartir el resumen como imagen o como texto. */
export function ShareSheet({ data, week, today, notify, onClose }: Props) {
  const weekRange: [string, string] = [week[0]!, week[6]! < today ? week[6]! : today]
  // Arranca en "Fechas" con la semana que se estaba mirando.
  const [mode, setMode] = useState<Mode>('dates')
  // Lo que está escrito en "Últimos N…" (puede quedar vacío mientras se tipea).
  const [amountText, setAmountText] = useState('2')
  const [unit, setUnit] = useState<SpanUnit>('weeks')
  const [range, setRange] = useState(weekRange)
  // Cambiar la clave vuelve a armar el calendario en el mes indicado.
  const [calendar, setCalendar] = useState({ key: 0, month: weekRange[1] })
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null)
  const [failed, setFailed] = useState(false)
  const [manual, setManual] = useState(false)
  useCloseOnBack(onClose)
  const panel = useRef<HTMLDivElement>(null)
  useSheetDismiss(panel, onClose)

  const amount = Math.min(MAX_AMOUNT, Math.max(1, Math.round(Number(amountText)) || 1))
  const [from, to] = useMemo(
    (): [string, string] => (mode === 'last' ? [lastSpanStart(today, amount, unit), today] : range),
    [mode, amount, unit, range, today],
  )
  const rangeDays = daysBetween(from, to)
  const summary = useMemo(() => periodSummary(data, from, to), [data, from, to])
  const empty = summary.score.marked === 0

  useEffect(() => {
    let cancelled = false
    setFailed(false)
    summaryCardImage(summary)
      .then((blob) => {
        if (cancelled) return
        const url = URL.createObjectURL(blob)
        // La imagen anterior queda a la vista hasta que llega la nueva (se libera abajo).
        setImage({ blob, url })
      })
      .catch(() => !cancelled && setFailed(true))
    return () => {
      cancelled = true
    }
  }, [summary])
  const imageUrl = image?.url
  useEffect(() => () => (imageUrl ? URL.revokeObjectURL(imageUrl) : undefined), [imageUrl])

  const shareImage = async () => {
    if (!image) return
    const file = new File([image.blob], `resumen-${from}-al-${to}.png`, { type: 'image/png' })
    if (navigator.canShare?.({ files: [file] })) {
      try {
        await navigator.share({ files: [file], title: 'Mi resumen' })
        return
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
      }
    }
    const link = document.createElement('a')
    link.href = image.url
    link.download = file.name
    link.click()
    notify({ text: 'Imagen descargada' })
  }

  const text = weekSummary(data, periodDates(from, to), today)
  const shareText = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: 'Mi resumen', text })
        return
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
      }
    }
    try {
      await navigator.clipboard.writeText(text)
      notify({ text: 'Resumen copiado' })
    } catch {
      setManual(true)
    }
  }

  const showRange = (next: [string, string], month: string) => {
    setRange(next)
    setCalendar((current) => ({ key: current.key + 1, month }))
  }
  const chooseMode = (next: Mode) => {
    // El calendario arranca con el mismo rango que se estaba viendo.
    if (next === 'dates' && mode === 'last') showRange([from, to], from)
    setMode(next)
  }

  const lastWeek = weekDates(addDays(today, -7))
  const lastMonthStart = addMonths(today.slice(0, 8) + '01', -1)
  const shortcuts: { label: string; range: [string, string] }[] = [
    { label: week.includes(today) ? 'Esta semana' : 'Esa semana', range: weekRange },
    ...(lastWeek[0] === week[0] ? [] : [{ label: 'Semana pasada', range: [lastWeek[0]!, lastWeek[6]!] as [string, string] }]),
    { label: monthName(lastMonthStart), range: [lastMonthStart, addDays(today.slice(0, 8) + '01', -1)] },
  ]
  const unitInfo = UNITS.find((entry) => entry.value === unit)!

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        ref={panel}
        className="sheet share-sheet"
        role="dialog"
        aria-modal="true"
        aria-label="Compartir resumen"
        onClick={(event) => event.stopPropagation()}
      >
        <header className="sheet-header copy-header">
          <h2>Compartir resumen</h2>
          <button type="button" className="icon-button" aria-label="Cerrar" onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>

        <div className="segmented" role="group" aria-label="Cómo elegir el período">
          <button type="button" aria-pressed={mode === 'last'} onClick={() => chooseMode('last')}>
            Últimos…
          </button>
          <button type="button" aria-pressed={mode === 'dates'} onClick={() => chooseMode('dates')}>
            Fechas
          </button>
        </div>

        {mode === 'last' ? (
          <div className="share-last">
            <label className="share-phrase">
              {unitInfo.prefix[amount === 1 ? 0 : 1]}
              <input
                type="number"
                inputMode="numeric"
                min={1}
                max={MAX_AMOUNT}
                value={amountText}
                aria-label="Cantidad"
                onChange={(event) => setAmountText(event.target.value)}
                onBlur={() => setAmountText(String(amount))}
                onFocus={(event) => event.target.select()}
              />
              {amount === 1 ? unitInfo.one : unitInfo.label}
            </label>
            <div className="segmented" role="group" aria-label="Unidad">
              {UNITS.map((entry) => (
                <button key={entry.value} type="button" aria-pressed={unit === entry.value} onClick={() => setUnit(entry.value)}>
                  {entry.label}
                </button>
              ))}
            </div>
          </div>
        ) : (
          <div className="share-dates">
            <div className="chips" role="group" aria-label="Atajos">
              {shortcuts.map((shortcut) => (
                <button
                  key={shortcut.label}
                  type="button"
                  className="chip"
                  aria-pressed={range[0] === shortcut.range[0] && range[1] === shortcut.range[1]}
                  onClick={() => showRange(shortcut.range, shortcut.range[1])}
                >
                  {shortcut.label}
                </button>
              ))}
            </div>
            <RangeCalendar
              key={calendar.key}
              from={range[0]}
              to={range[1]}
              max={today}
              initialMonth={calendar.month}
              onChange={(start, end) => setRange([start, end])}
            />
          </div>
        )}
        <p className="share-range" aria-live="polite">
          Del {dayAndMonth(from)} al {dayAndMonth(to)} · {rangeDays} {rangeDays === 1 ? 'día' : 'días'}
        </p>

        <div className="share-preview">
          {image && !failed ? (
            <img src={image.url} alt={`Resumen del ${from} al ${to}`} />
          ) : (
            <p className="hint">{failed ? 'No se pudo armar la imagen. Probá compartir como texto.' : 'Armando la imagen…'}</p>
          )}
        </div>
        {empty && <p className="hint">No hay comidas registradas en este período.</p>}
        {!summary.training.goal && (
          <p className="hint">Para ver si cumplís tu objetivo de entrenamiento, cargalo en Ajustes → Objetivos.</p>
        )}

        <div className="sheet-footer share-actions">
          <button type="button" className="button block" onClick={shareImage} disabled={!image || failed || empty}>
            <Icon name="share" size={18} />
            Compartir imagen
          </button>
          <button type="button" className="button secondary block" onClick={shareText} disabled={empty}>
            Compartir como texto
          </button>
        </div>
        {manual && <textarea readOnly value={text} rows={10} aria-label="Resumen" onFocus={(event) => event.target.select()} />}
      </div>
    </div>
  )
}
