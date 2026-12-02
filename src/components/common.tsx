import {
  useEffect,
  useRef,
  useState,
  type AnimationEvent,
  type PointerEvent,
  type ReactNode,
  type RefObject,
  type TouchEvent,
} from 'react'
import type { MealTheme } from '../domain/mealTheme'
import { sectionHint } from '../domain/parsing'
import { STATUSES } from '../domain/tracking'
import type { Section, Status } from '../domain/types'
import { Icon, type IconName } from './icons'

export const vibrate = () => navigator.vibrate?.(10)

/** Pantalla ancha: la app usa el diseño de escritorio. */
export const DESKTOP_QUERY = '(min-width: 1024px)'

export function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const list = window.matchMedia(query)
    const onChange = () => setMatches(list.matches)
    onChange()
    list.addEventListener('change', onChange)
    return () => list.removeEventListener('change', onChange)
  }, [query])
  return matches
}

/** Pendiente del `history.back()` de una capa recién cerrada (ver `useCloseOnBack`). */
let pendingBack: ReturnType<typeof setTimeout> | null = null

/**
 * Hace que el botón "atrás" (Android, gesto o navegador) cierre esta capa (panel, menú)
 * en vez de navegar la pantalla de abajo. Al abrirse agrega una entrada al historial con la
 * misma URL; si se cierra por otro lado (X, Escape, tocar afuera) la saca con `history.back()`.
 * El `back` se difiere un tick para que un remontaje inmediato (StrictMode, o cerrar una capa
 * y abrir otra) reuse la entrada en vez de apilar otra.
 */
export function useCloseOnBack(onClose: () => void) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (pendingBack !== null) {
      clearTimeout(pendingBack)
      pendingBack = null
    } else {
      window.history.pushState({ ...(window.history.state ?? {}), layer: true }, '')
    }
    let popped = false
    const onPop = () => {
      popped = true
      closeRef.current()
    }
    window.addEventListener('popstate', onPop)
    return () => {
      window.removeEventListener('popstate', onPop)
      if (popped) return
      pendingBack = setTimeout(() => {
        pendingBack = null
        window.history.back()
      }, 0)
    }
  }, [])
}

const LONG_PRESS_MS = 450

/**
 * Mientras el dedo sigue apoyado, evita que el sistema seleccione texto o abra su menú
 * (lupa, "Copiar"…). Hace falta a nivel documento: el menú rápido aparece debajo del dedo
 * antes de que el navegador dispare su propia pulsación larga, y esta caería sobre él.
 * Si la pulsación larga se disparó, también anula el click que el navegador genera al
 * soltar, que si no caería sobre el fondo del menú recién abierto y lo cerraría.
 */
function blockSelectionUntilRelease(fired: () => boolean) {
  const block = (event: Event) => event.preventDefault()
  const swallowClick = (event: MouseEvent) => {
    event.preventDefault()
    event.stopPropagation()
    window.removeEventListener('click', swallowClick, true)
  }
  const release = (event?: Event) => {
    document.removeEventListener('selectstart', block, true)
    document.removeEventListener('contextmenu', block, true)
    window.removeEventListener('pointerup', release, true)
    window.removeEventListener('pointercancel', release, true)
    if (event?.type === 'pointerup' && fired()) {
      window.addEventListener('click', swallowClick, true)
      setTimeout(() => window.removeEventListener('click', swallowClick, true), 400)
    }
  }
  document.addEventListener('selectstart', block, true)
  document.addEventListener('contextmenu', block, true)
  window.addEventListener('pointerup', release, true)
  window.addEventListener('pointercancel', release, true)
  return release
}

/** Mantener apretado: llama a `onLong` con el rect del elemento y anula el click que sigue. */
export function useLongPress(onLong: (rect: DOMRect) => void) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
  const start = useRef({ x: 0, y: 0 })
  const fired = useRef(false)
  const release = useRef<(() => void) | undefined>(undefined)
  const cancel = () => clearTimeout(timer.current)
  useEffect(
    () => () => {
      clearTimeout(timer.current)
      release.current?.()
    },
    [],
  )
  return {
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      fired.current = false
      start.current = { x: event.clientX, y: event.clientY }
      const target = event.currentTarget
      cancel()
      release.current?.()
      release.current = blockSelectionUntilRelease(() => fired.current)
      timer.current = setTimeout(() => {
        fired.current = true
        window.getSelection()?.removeAllRanges()
        vibrate()
        onLong(target.getBoundingClientRect())
      }, LONG_PRESS_MS)
    },
    onPointerMove: (event: PointerEvent<HTMLElement>) => {
      if (Math.hypot(event.clientX - start.current.x, event.clientY - start.current.y) > 10) cancel()
    },
    onPointerUp: cancel,
    onPointerLeave: cancel,
    onPointerCancel: cancel,
    onContextMenu: (event: { preventDefault: () => void }) => event.preventDefault(),
  }
}

export type DayDirection = 'next' | 'previous'

/** Cambio de día pedido por gesto o botón: el día que entra lo usa para elegir de qué lado aparece. */
let pendingEnter: { date: string; direction: DayDirection; at: number } | null = null

export function announceDayChange(date: string, direction: DayDirection) {
  pendingEnter = { date, direction, at: Date.now() }
}

/**
 * Clase de entrada del día recién montado (`day-enter-next` / `day-enter-previous`), si se llegó
 * con un gesto o un botón de día anterior/siguiente. Se limpia al terminar la animación.
 */
export function useDayEnter(date: string) {
  const [direction, setDirection] = useState(() => {
    const pending = pendingEnter
    return pending && pending.date === date && Date.now() - pending.at < 1500 ? pending.direction : null
  })
  useEffect(() => {
    if (pendingEnter?.date === date) pendingEnter = null
  }, [date])
  return {
    className: direction ? `day-enter-${direction}` : '',
    onAnimationEnd: (event: AnimationEvent<HTMLElement>) => {
      if (event.target === event.currentTarget) setDirection(null)
    },
  }
}

const SWIPE_DISTANCE = 70
const reducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * Deslizar horizontalmente con respuesta visual: el elemento de `ref` sigue al dedo (con resistencia),
 * al soltar pasado el umbral sale hacia ese lado y llama al handler; si no, vuelve a su lugar.
 * Ignora gestos mayormente verticales (el navegador sigue haciendo scroll: el elemento necesita
 * `touch-action: pan-y`) y los que empiezan en un campo de texto. Sin `left`/`right` ese lado
 * solo se estira un poco y vuelve.
 */
export function useSwipe<T extends HTMLElement>(options: { left?: () => void; right?: () => void; enabled?: boolean }) {
  const ref = useRef<T>(null)
  const gesture = useRef<{
    x: number
    y: number
    axis: 'x' | 'y' | null
    dx: number
    last: { x: number; t: number }
    velocity: number
  } | null>(null)
  const leaving = useRef(false)
  const enabled = options.enabled ?? true

  const place = (offset: number, transition = '') => {
    const element = ref.current
    if (!element) return
    element.style.transition = transition
    element.style.transform = offset ? `translate3d(${offset}px, 0, 0)` : ''
    element.style.willChange = offset && !transition ? 'transform' : ''
  }
  const springBack = () => place(0, 'transform 320ms cubic-bezier(0.34, 1.4, 0.64, 1)')

  // Si se deshabilita a mitad de gesto (se abrió un menú), volver a su lugar.
  useEffect(() => {
    if (!enabled && gesture.current) {
      gesture.current = null
      springBack()
    }
  })

  const handlers = {
    onTouchStart: (event: TouchEvent) => {
      const touch = event.touches[0]
      const field = (event.target as HTMLElement).closest('input, textarea, select')
      if (!enabled || leaving.current || !touch || field || event.touches.length !== 1) {
        gesture.current = null
        return
      }
      const now = event.timeStamp
      gesture.current = {
        x: touch.clientX,
        y: touch.clientY,
        axis: null,
        dx: 0,
        last: { x: touch.clientX, t: now },
        velocity: 0,
      }
    },
    onTouchMove: (event: TouchEvent) => {
      const current = gesture.current
      const touch = event.touches[0]
      if (!current || !touch) return
      if (!enabled || event.touches.length !== 1) {
        gesture.current = null
        springBack()
        return
      }
      const dx = touch.clientX - current.x
      const dy = touch.clientY - current.y
      if (!current.axis) {
        if (Math.hypot(dx, dy) < 10) return
        current.axis = Math.abs(dx) > Math.abs(dy) * 1.5 ? 'x' : 'y'
      }
      if (current.axis !== 'x') return
      const dt = event.timeStamp - current.last.t
      if (dt > 0) current.velocity = (touch.clientX - current.last.x) / dt
      current.last = { x: touch.clientX, t: event.timeStamp }
      current.dx = dx
      if (reducedMotion()) return
      const allowed = dx < 0 ? options.left : options.right
      // Con resistencia; hacia un lado sin destino, apenas se estira.
      const offset = allowed ? dx * 0.6 : (dx / (1 + Math.abs(dx) / 80)) * 0.35
      place(offset)
    },
    onTouchEnd: () => finish(),
    onTouchCancel: () => {
      gesture.current = null
      springBack()
    },
  }

  const finish = () => {
    const current = gesture.current
    gesture.current = null
    if (!current || current.axis !== 'x') return
    const { dx, velocity } = current
    const handler = dx < 0 ? options.left : options.right
    const flick = Math.abs(dx) >= 30 && Math.abs(velocity) >= 0.4 && Math.sign(velocity) === Math.sign(dx)
    if (!handler || !enabled || (Math.abs(dx) < SWIPE_DISTANCE && !flick)) {
      springBack()
      return
    }
    if (reducedMotion() || !ref.current) {
      handler()
      return
    }
    leaving.current = true
    const element = ref.current
    place(Math.sign(dx) * element.offsetWidth, 'transform 180ms cubic-bezier(0.4, 0, 1, 1), opacity 180ms linear')
    element.style.opacity = '0'
    setTimeout(() => {
      handler()
      // Si la pantalla no se reemplazó (no hubo cambio de ruta), que vuelva a verse.
      setTimeout(() => {
        leaving.current = false
        if (ref.current) {
          ref.current.style.opacity = ''
          place(0)
        }
      }, 400)
    }, 170)
  }

  return { ref, handlers }
}

/**
 * - `primary`: "Como el plan" ancho arriba y las otras debajo (tarjeta Ahora).
 * - `grid`: 2×2, o 3 en fila sin "No la comí" (hoja de detalle).
 * - `compact`: todas en fila con etiqueta chica (postre).
 * - `inline`: píldoras en fila con ícono y etiqueta (escritorio).
 * - `row`: todas en fila, ícono arriba de la etiqueta (comida actual en el celu).
 * - `icons`: solo íconos redondos, la etiqueta queda para lectores de pantalla (postre en el celu).
 *
 * `skippable: false` saca "No la comí": una comida agregada es algo que se comió.
 */
export function StatusChoices(props: {
  label: string
  value?: Status
  variant: 'primary' | 'grid' | 'compact' | 'inline' | 'row' | 'icons'
  skippable?: boolean
  onSelect: (status: Status) => void
}) {
  const options = STATUSES.filter((status) => status.value !== 'skipped' || props.skippable !== false)
  return (
    <div
      className={`choices choices-${props.variant}`}
      data-has-value={props.value !== undefined}
      data-count={options.length}
      role="group"
      aria-label={props.label}
    >
      {options.map((status) => (
        <button
          key={status.value}
          type="button"
          className={`choice choice-${status.value}`}
          aria-pressed={props.value === status.value}
          aria-label={props.variant === 'icons' ? status.label : undefined}
          onClick={() => {
            vibrate()
            props.onSelect(status.value)
          }}
        >
          <Icon name={status.value} size={props.variant === 'compact' || props.variant === 'inline' ? 18 : 22} />
          {props.variant !== 'icons' && <span>{status.label}</span>}
        </button>
      ))}
    </div>
  )
}

/** Listas del plan, siempre visibles (pestaña Plan). */
export function SectionList({ sections }: { sections: Section[] }) {
  return (
    <>
      {sections.map((section, index) => (
        <section className="plan-section" key={index}>
          <h3>{section.title}</h3>
          {section.quantity && <p className="quantity">{section.quantity}</p>}
          {section.rule && <p className="rule">{section.rule}</p>}
          <ul>
            {section.options.map((option, optionIndex) => (
              <li key={optionIndex}>{option}</li>
            ))}
          </ul>
        </section>
      ))}
    </>
  )
}

/** Listas del plan plegables, para consultar antes de comer. */
export function PlanOptions({ sections }: { sections: Section[] }) {
  return (
    <div className="plan-options">
      {sections.map((section, index) => (
        <details key={index}>
          <summary>
            <span>
              {section.title}
              {section.quantity && <b className="quantity"> · {section.quantity}</b>}
            </span>
            <small className="hint-line">{sectionHint(section)}</small>
          </summary>
          {section.rule && <p className="rule">{section.rule}</p>}
          <ul>
            {section.options.map((option, optionIndex) => (
              <li key={optionIndex}>{option}</li>
            ))}
          </ul>
        </details>
      ))}
    </div>
  )
}

export function DateNav(props: {
  eyebrow: ReactNode
  title: string
  previous: string
  next: string | null
  unit: string
  /** Avisa antes de navegar con las flechas (para animar el cambio en esa dirección). */
  onNavigate?: (direction: DayDirection) => void
  /** Acciones de la pantalla (menú, compartir), antes de las flechas. */
  actions?: ReactNode
}) {
  return (
    <header className="date-nav">
      <div>
        <p>{props.eyebrow}</p>
        <h1>{props.title}</h1>
      </div>
      <div className="date-nav-buttons">
        {props.actions}
        <a
          className="icon-button"
          href={props.previous}
          aria-label={`${props.unit} anterior`}
          onClick={() => props.onNavigate?.('previous')}
        >
          <Icon name="left" />
        </a>
        {props.next ? (
          <a
            className="icon-button"
            href={props.next}
            aria-label={`${props.unit} siguiente`}
            onClick={() => props.onNavigate?.('next')}
          >
            <Icon name="right" />
          </a>
        ) : (
          <span className="icon-button disabled" aria-hidden="true">
            <Icon name="right" />
          </span>
        )}
      </div>
    </header>
  )
}

/** Aro chico de avance (registradas sobre el total). */
export function ProgressRing({ value }: { value: number }) {
  const length = 2 * Math.PI * 7
  return (
    <svg className="progress-ring" viewBox="0 0 18 18" width="16" height="16" aria-hidden="true">
      <circle cx="9" cy="9" r="7" />
      <circle cx="9" cy="9" r="7" strokeDasharray={`${length * value} ${length}`} transform="rotate(-90 9 9)" />
    </svg>
  )
}

export function MealBadge({ theme, className = '' }: { theme: MealTheme; className?: string }) {
  return (
    <span className={`meal-badge ${className}`}>
      <Icon name={theme} size={className ? 24 : 32} />
    </span>
  )
}

export interface ToastMessage {
  id: number
  text: string
  action?: { label: string; run: () => void }
}

export type Notify = (toast: Omit<ToastMessage, 'id'>) => void

export function Toast({ toast, onDismiss }: { toast: ToastMessage | null; onDismiss: () => void }) {
  useEffect(() => {
    if (!toast) return
    const timer = setTimeout(onDismiss, 6000)
    return () => clearTimeout(timer)
  }, [toast, onDismiss])

  return (
    <div className="toast-region" role="status" aria-live="polite">
      {toast && (
        <div className="toast" key={toast.id}>
          <span>{toast.text}</span>
          {toast.action && (
            <button
              type="button"
              className="toast-action"
              onClick={() => {
                toast.action!.run()
                onDismiss()
              }}
            >
              {toast.action.label}
            </button>
          )}
        </div>
      )}
    </div>
  )
}

const SHEET_CLOSE_DISTANCE = 110

/**
 * Cerrar una hoja inferior arrastrándola hacia abajo. La hoja sigue al dedo y el fondo se aclara;
 * al soltar pasado el umbral (o con un tirón rápido) sale por abajo y llama a `onClose`, si no
 * vuelve a su lugar. Solo arranca si el contenido está arriba de todo (si no, el gesto es scroll),
 * no desde un campo de texto, y solo cuando la hoja está pegada abajo (en escritorio Ajustes es
 * un panel flotante y no se arrastra).
 */
export function useSheetDismiss<T extends HTMLElement>(ref: RefObject<T | null>, onClose: () => void) {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    const sheet = ref.current
    if (!sheet) return
    const backdrop = sheet.parentElement
    let gesture: {
      x: number
      y: number
      axis: 'x' | 'y' | null
      dy: number
      last: { y: number; t: number }
      velocity: number
    } | null = null
    let leaving = false

    const place = (offset: number, transition = '') => {
      sheet.style.transition = transition
      sheet.style.transform = offset ? `translate3d(0, ${offset}px, 0)` : ''
      sheet.style.willChange = offset && !transition ? 'transform' : ''
      if (backdrop) {
        backdrop.style.transition = transition ? transition.replace('transform', 'background-color') : ''
        const progress = Math.min(1, offset / Math.max(1, sheet.offsetHeight))
        backdrop.style.backgroundColor = offset
          ? `color-mix(in srgb, var(--backdrop) ${Math.round((1 - progress) * 100)}%, transparent)`
          : ''
      }
    }
    const springBack = () => place(0, 'transform 280ms cubic-bezier(0.34, 1.3, 0.64, 1)')

    const onStart = (event: globalThis.TouchEvent) => {
      gesture = null
      const touch = event.touches[0]
      const target = event.target as HTMLElement
      if (leaving || !touch || event.touches.length !== 1) return
      if (target.closest('input, textarea, select, [contenteditable="true"]')) return
      if (sheet.scrollTop > 0) return
      if (sheet.getBoundingClientRect().bottom < window.innerHeight - 2) return
      gesture = {
        x: touch.clientX,
        y: touch.clientY,
        axis: null,
        dy: 0,
        last: { y: touch.clientY, t: event.timeStamp },
        velocity: 0,
      }
    }

    const onMove = (event: globalThis.TouchEvent) => {
      const current = gesture
      const touch = event.touches[0]
      if (!current || !touch) return
      if (event.touches.length !== 1) {
        gesture = null
        springBack()
        return
      }
      const dx = touch.clientX - current.x
      const dy = touch.clientY - current.y
      if (!current.axis) {
        if (Math.hypot(dx, dy) < 8) return
        // Solo hacia abajo y mayormente vertical; hacia arriba es scroll normal.
        if (dy <= 0 || Math.abs(dy) < Math.abs(dx) * 1.2 || sheet.scrollTop > 0) {
          gesture = null
          return
        }
        current.axis = 'y'
      }
      // Que el navegador no haga scroll ni rebote mientras se arrastra la hoja.
      if (event.cancelable) event.preventDefault()
      const dt = event.timeStamp - current.last.t
      if (dt > 0) current.velocity = (touch.clientY - current.last.y) / dt
      current.last = { y: touch.clientY, t: event.timeStamp }
      current.dy = Math.max(0, dy)
      place(current.dy)
    }

    const onEnd = () => {
      const current = gesture
      gesture = null
      if (!current || current.axis !== 'y') return
      const { dy, velocity } = current
      const flick = dy >= 30 && velocity >= 0.4
      if (dy < SHEET_CLOSE_DISTANCE && !flick) {
        springBack()
        return
      }
      if (reducedMotion()) {
        place(0)
        closeRef.current()
        return
      }
      leaving = true
      place(sheet.offsetHeight + 40, 'transform 200ms cubic-bezier(0.4, 0, 1, 1)')
      setTimeout(() => {
        closeRef.current()
        // Si la hoja sigue montada (no se cerró), que vuelva a verse.
        setTimeout(() => {
          leaving = false
          if (sheet.isConnected) place(0)
        }, 300)
      }, 190)
    }

    const onCancel = () => {
      if (gesture?.axis === 'y') springBack()
      gesture = null
    }

    sheet.addEventListener('touchstart', onStart, { passive: true })
    sheet.addEventListener('touchmove', onMove, { passive: false })
    sheet.addEventListener('touchend', onEnd)
    sheet.addEventListener('touchcancel', onCancel)
    return () => {
      sheet.removeEventListener('touchstart', onStart)
      sheet.removeEventListener('touchmove', onMove)
      sheet.removeEventListener('touchend', onEnd)
      sheet.removeEventListener('touchcancel', onCancel)
    }
  }, [ref])
}

/** Grupo de Ajustes: etiqueta chica arriba, filas en una tarjeta y una aclaración abajo. */
export function SettingsSection({ title, footer, children }: { title: string; footer?: ReactNode; children: ReactNode }) {
  return (
    <section className="settings-section">
      <h3 className="settings-label">{title}</h3>
      <div className="settings-group">{children}</div>
      {footer && <p className="settings-footer">{footer}</p>}
    </section>
  )
}

export function SettingsIcon({ name, tone = 'accent' }: { name: IconName; tone?: 'accent' | 'entreno' }) {
  return (
    <span className={`settings-icon tone-${tone}`} aria-hidden="true">
      <Icon name={name} size={18} />
    </span>
  )
}
