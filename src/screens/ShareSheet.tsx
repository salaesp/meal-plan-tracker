import { useEffect, useMemo, useRef, useState } from 'react'
import { useCloseOnBack, useSheetDismiss, type Notify } from '../components/common'
import { Icon } from '../components/icons'
import { summaryCardImage } from '../components/summaryCard'
import { addDays } from '../domain/dates'
import { periodDates, periodSummary } from '../domain/summary'
import { weekSummary } from '../domain/tracking'
import type { AppData } from '../domain/types'

type Period = 'week' | '14' | '30' | 'custom'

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
  const [period, setPeriod] = useState<Period>('week')
  const [customFrom, setCustomFrom] = useState(addDays(today, -59))
  const [image, setImage] = useState<{ blob: Blob; url: string } | null>(null)
  const [failed, setFailed] = useState(false)
  const [manual, setManual] = useState(false)
  useCloseOnBack(onClose)
  const panel = useRef<HTMLDivElement>(null)
  useSheetDismiss(panel, onClose)

  const [from, to] = useMemo((): [string, string] => {
    if (period === 'week') return [week[0]!, week[6]! < today ? week[6]! : today]
    if (period === 'custom') return [customFrom <= today ? customFrom : today, today]
    return [addDays(today, 1 - Number(period)), today]
  }, [period, customFrom, week, today])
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

  const options: { value: Period; label: string }[] = [
    { value: 'week', label: week.includes(today) ? 'Esta semana' : 'Esa semana' },
    { value: '14', label: '14 días' },
    { value: '30', label: '30 días' },
    { value: 'custom', label: 'Desde…' },
  ]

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

        <div className="chips" role="group" aria-label="Período">
          {options.map((option) => (
            <button
              key={option.value}
              type="button"
              className="chip"
              aria-pressed={period === option.value}
              onClick={() => setPeriod(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
        {period === 'custom' && (
          <label className="field share-from">
            Desde el
            <input type="date" value={customFrom} max={today} onChange={(event) => event.target.value && setCustomFrom(event.target.value)} />
          </label>
        )}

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
