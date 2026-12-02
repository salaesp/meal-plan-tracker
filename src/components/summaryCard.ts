/**
 * Dibuja la tarjeta del resumen en un canvas, para compartirla como imagen.
 * La paleta es fija (no sigue el tema): es una imagen que se manda por chat.
 */
import { formatRange, parseISODate } from '../domain/dates'
import { cardCopy, GOOD_DAY, type PeriodSummary } from '../domain/summary'

const WIDTH = 360
const SCALE = 3
const PAD = 26
const INNER = WIDTH - PAD * 2
const MIN_HEIGHT = 600

const C = {
  bg: '#24473d',
  ink: '#f6f1e9',
  soft: '#b9d3c9',
  line: '#3b6457',
  box: 'rgba(255, 255, 255, 0.07)',
  done: '#9fd8c3',
  good: '#6fb9a0',
  partial: '#a9cbe6',
  failed: '#f0b277',
  train: '#f2a7c3',
}

const UI = '"Figtree Variable", system-ui, sans-serif'
const DISPLAY = '"Fraunces Variable", Georgia, serif'
const font = (weight: number, size: number, family = UI) => `${weight} ${size}px ${family}`

type Ctx = CanvasRenderingContext2D

function wrap(ctx: Ctx, text: string, max: number): string[] {
  const lines: string[] = []
  let line = ''
  for (const word of text.split(' ')) {
    const next = line ? `${line} ${word}` : word
    if (line && ctx.measureText(next).width > max) {
      lines.push(line)
      line = word
    } else line = next
  }
  if (line) lines.push(line)
  return lines
}

function lines(ctx: Ctx, text: string, x: number, y: number, max: number, height: number): number {
  const all = wrap(ctx, text, max)
  all.forEach((line, index) => ctx.fillText(line, x, y + index * height))
  return all.length * height
}

function box(ctx: Ctx, x: number, y: number, w: number, h: number, r: number | number[]) {
  ctx.beginPath()
  ctx.roundRect(x, y, w, h, r)
}

function setSpacing(ctx: Ctx, value: string) {
  if ('letterSpacing' in ctx) (ctx as Ctx & { letterSpacing: string }).letterSpacing = value
}

/** Dibuja la tarjeta y devuelve el alto que ocupó (en px lógicos). */
function layout(ctx: Ctx, summary: PeriodSummary, height: number): number {
  const copy = cardCopy(summary, formatRange(summary.from, summary.to))
  const { score } = summary
  ctx.textBaseline = 'top'
  ctx.fillStyle = C.bg
  ctx.fillRect(0, 0, WIDTH, height)

  let y = 28
  ctx.font = font(600, 11.5)
  ctx.fillStyle = C.soft
  setSpacing(ctx, '1.2px')
  ctx.fillText(copy.eyebrow.toUpperCase(), PAD, y)
  setSpacing(ctx, '0px')
  y += 22

  ctx.font = font(600, 25, DISPLAY)
  ctx.fillStyle = C.ink
  y += lines(ctx, copy.title, PAD, y, INNER, 29) + 16

  // Anillo con el cumplimiento y el reparto de estados.
  const cx = PAD + 56
  const cy = y + 56
  ctx.lineWidth = 12
  ctx.strokeStyle = C.line
  ctx.beginPath()
  ctx.arc(cx, cy, 46, 0, Math.PI * 2)
  ctx.stroke()
  let start = -Math.PI / 2
  for (const [count, color] of [
    [score.counts.done, C.done],
    [score.counts.partial, C.partial],
    [score.counts.failed, C.failed],
  ] as const) {
    if (!count) continue
    const sweep = (count / score.marked) * Math.PI * 2
    ctx.strokeStyle = color
    ctx.beginPath()
    ctx.arc(cx, cy, 46, start + 0.02, start + sweep - 0.02)
    ctx.stroke()
    start += sweep
  }
  const number = copy.percent === null ? '–' : String(copy.percent)
  ctx.font = font(600, 34, DISPLAY)
  const numberWidth = ctx.measureText(number).width
  ctx.font = font(600, 16, DISPLAY)
  const signWidth = copy.percent === null ? 0 : ctx.measureText('%').width + 1
  const left = cx - (numberWidth + signWidth) / 2
  ctx.fillStyle = C.ink
  ctx.font = font(600, 34, DISPLAY)
  ctx.fillText(number, left, cy - 18)
  if (signWidth) {
    ctx.font = font(600, 16, DISPLAY)
    ctx.fillText('%', left + numberWidth + 1, cy - 1)
  }

  const textX = PAD + 128
  const textW = INNER - 128
  ctx.font = font(600, 16)
  const strong = wrap(ctx, 'de cumplimiento del plan', textW)
  ctx.font = font(400, 13.5)
  const detail = [
    ...wrap(ctx, 'Lo parecido cuenta la mitad', textW),
    ...wrap(ctx, `${score.marked} de ${score.total} comidas registradas`, textW),
  ]
  let ty = cy - (strong.length * 21 + 4 + detail.length * 18) / 2
  ctx.font = font(600, 16)
  ctx.fillStyle = C.ink
  strong.forEach((line) => {
    ctx.fillText(line, textX, ty)
    ty += 21
  })
  ty += 4
  ctx.font = font(400, 13.5)
  ctx.fillStyle = C.soft
  detail.forEach((line) => {
    ctx.fillText(line, textX, ty)
    ty += 18
  })
  y += 112 + 18

  // Conteos por estado.
  const counts = [
    [score.counts.done, 'Como el plan', C.done],
    [score.counts.partial, 'Parecido', C.partial],
    [score.counts.failed, 'Distinto', C.failed],
  ] as const
  const countW = (INNER - 16) / 3
  ctx.font = font(500, 11.5)
  const labelLines = counts.map(([, label]) => wrap(ctx, label, countW - 33))
  const countH = 40 + Math.max(...labelLines.map((entry) => entry.length)) * 14 + 6
  counts.forEach(([value, , color], index) => {
    const x = PAD + index * (countW + 8)
    ctx.strokeStyle = C.line
    ctx.lineWidth = 1
    box(ctx, x + 0.5, y + 0.5, countW - 1, countH - 1, 14)
    ctx.stroke()
    ctx.fillStyle = C.ink
    ctx.font = font(600, 22, DISPLAY)
    ctx.fillText(String(value), x + 10, y + 9)
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.arc(x + 14, y + 46, 4, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = C.soft
    ctx.font = font(500, 11.5)
    labelLines[index]!.forEach((line, row) => ctx.fillText(line, x + 23, y + 40 + row * 14))
  })
  y += countH + 20

  y = summary.dates.length <= 14 ? dayBars(ctx, summary, y) : calendar(ctx, summary, y)
  y += 20

  // Hábitos: los que el plan tiene.
  const habits: { value: string; label: string; pips?: boolean[] }[] = []
  if (summary.water) {
    const liters = summary.water.liters.toLocaleString('es-AR')
    habits.push({ value: `${summary.water.met}/${summary.water.days}`, label: `días con ${liters} L de agua` })
  }
  habits.push({ value: copy.training.value, label: copy.training.label, pips: copy.training.weeks })
  if (summary.supplements) {
    habits.push({ value: `${summary.supplements.complete}/${summary.supplements.days}`, label: 'días con suplementos' })
  }
  const habitW = (INNER - 8 * (habits.length - 1)) / habits.length
  ctx.font = font(400, 12)
  const habitLabels = habits.map((habit) => wrap(ctx, habit.label, habitW - 20))
  const pipRows = (pips: boolean[] = []) => (pips.length ? Math.ceil(pips.length / Math.floor((habitW - 20 + 3) / 15)) : 0)
  const habitH = Math.max(...habits.map((habit, index) => 30 + habitLabels[index]!.length * 15 + pipRows(habit.pips) * 9)) + 10
  habits.forEach((habit, index) => {
    const x = PAD + index * (habitW + 8)
    ctx.fillStyle = C.box
    box(ctx, x, y, habitW, habitH, 12)
    ctx.fill()
    ctx.fillStyle = C.ink
    ctx.font = font(600, 16)
    ctx.fillText(habit.value, x + 10, y + 9)
    ctx.fillStyle = C.soft
    ctx.font = font(400, 12)
    habitLabels[index]!.forEach((line, row) => ctx.fillText(line, x + 10, y + 30 + row * 15))
    const perRow = Math.max(1, Math.floor((habitW - 20 + 3) / 15))
    habit.pips?.forEach((met, pip) => {
      ctx.fillStyle = met ? C.done : C.line
      box(ctx, x + 10 + (pip % perRow) * 15, y + 34 + habitLabels[index]!.length * 15 + Math.floor(pip / perRow) * 9, 12, 5, 2.5)
      ctx.fill()
    })
  })
  y += habitH + 20

  if (copy.note) {
    ctx.font = font(500, 15.5, DISPLAY)
    const noteH = wrap(ctx, copy.note, INNER - 12).length * 21
    ctx.fillStyle = C.done
    ctx.fillRect(PAD, y - 1, 2, noteH)
    ctx.fillStyle = C.ink
    lines(ctx, copy.note, PAD + 12, y, INNER - 12, 21)
    y += noteH + 20
  }

  const footerY = Math.max(y + 8, height - 22 - 13)
  ctx.font = font(500, 11)
  ctx.fillStyle = C.soft
  ctx.fillText('Mi plan de comidas', PAD, footerY)
  let plan = summary.planName
  while (plan.length > 3 && ctx.measureText(plan).width > INNER / 2) plan = `${plan.slice(0, -2).trimEnd()}…`
  ctx.textAlign = 'right'
  ctx.fillText(plan, WIDTH - PAD, footerY)
  ctx.textAlign = 'left'
  return footerY + 13 + 22
}

/** Hasta dos semanas: una barra por día, apilada por estado. */
function dayBars(ctx: Ctx, summary: PeriodSummary, y: number): number {
  const count = summary.days.length
  const gap = count > 7 ? 4 : 7
  const w = (INNER - gap * (count - 1)) / count
  const area = 74
  summary.days.forEach(({ date, score, trained }, index) => {
    const x = PAD + index * (w + gap)
    if (score.total) {
      const full = (score.marked / score.total) * area
      ctx.fillStyle = C.line
      box(ctx, x, y + area - Math.max(full, 6), w, Math.max(full, 6), [7, 7, 3, 3])
      ctx.fill()
      if (score.marked) {
        ctx.save()
        box(ctx, x, y + area - full, w, full, [7, 7, 3, 3])
        ctx.clip()
        let bottom = y + area
        for (const [n, color] of [
          [score.counts.done, C.done],
          [score.counts.partial, C.partial],
          [score.counts.failed, C.failed],
        ] as const) {
          const h = (n / score.marked) * full
          ctx.fillStyle = color
          ctx.fillRect(x, bottom - h, w, h)
          bottom -= h
        }
        ctx.restore()
      }
    }
    ctx.font = font(600, 11)
    ctx.fillStyle = C.soft
    ctx.textAlign = 'center'
    ctx.fillText(['D', 'L', 'M', 'M', 'J', 'V', 'S'][parseISODate(date).getDay()]!, x + w / 2, y + area + 6)
    ctx.textAlign = 'left'
    if (trained) dumbbell(ctx, x + w / 2, y + area + 28)
  })
  return y + area + (summary.days.some((day) => day.trained) ? 40 : 20)
}

/** Marca de "entrené": una pesa chica centrada en (cx, cy). */
function dumbbell(ctx: Ctx, cx: number, cy: number) {
  ctx.fillStyle = C.train
  box(ctx, cx - 6, cy - 1, 12, 2, 1)
  ctx.fill()
  box(ctx, cx - 6.5, cy - 4, 3, 8, 1.2)
  ctx.fill()
  box(ctx, cx + 3.5, cy - 4, 3, 8, 1.2)
  ctx.fill()
}

/** Más de dos semanas: calendario de lunes a domingo, coloreado por cumplimiento. */
function calendar(ctx: Ctx, summary: PeriodSummary, y: number): number {
  const lead = (parseISODate(summary.from).getDay() + 6) % 7
  const rows = Math.ceil((lead + summary.days.length) / 7)
  const cell = Math.max(12, Math.min(28, Math.floor(200 / rows) - 4))
  const gap = 4
  ctx.font = font(600, 10.5)
  ctx.fillStyle = C.soft
  ctx.textAlign = 'center'
  ;['L', 'M', 'M', 'J', 'V', 'S', 'D'].forEach((letter, column) => ctx.fillText(letter, PAD + column * (cell + gap) + cell / 2, y))
  ctx.textAlign = 'left'
  y += 16
  const color = (ratio: number | null) =>
    ratio === null ? C.line : ratio >= 0.9 ? C.done : ratio >= GOOD_DAY ? C.good : ratio >= 0.5 ? C.partial : C.failed
  summary.days.forEach(({ score, trained }, index) => {
    const slot = lead + index
    const x = PAD + (slot % 7) * (cell + gap)
    const top = y + Math.floor(slot / 7) * (cell + gap)
    ctx.fillStyle = color(score.ratio)
    box(ctx, x, top, cell, cell, cell / 4)
    ctx.fill()
    if (trained) {
      ctx.fillStyle = C.bg
      ctx.beginPath()
      ctx.arc(x + cell / 2, top + cell / 2, Math.max(3, cell / 5) + 1.5, 0, Math.PI * 2)
      ctx.fill()
      ctx.fillStyle = C.train
      ctx.beginPath()
      ctx.arc(x + cell / 2, top + cell / 2, Math.max(3, cell / 5), 0, Math.PI * 2)
      ctx.fill()
    }
  })
  y += rows * (cell + gap) + 6

  // Referencias del color.
  ctx.font = font(500, 11)
  let x = PAD
  for (const [label, swatch] of [
    ['90% o más', C.done],
    ['75 a 89%', C.good],
    ['50 a 74%', C.partial],
    ['menos de 50%', C.failed],
    ...(summary.days.some((day) => day.trained) ? ([['entrené', C.train]] as const) : []),
  ] as const) {
    const w = 14 + ctx.measureText(label).width
    if (x + w > PAD + INNER) {
      x = PAD
      y += 16
    }
    ctx.fillStyle = swatch
    box(ctx, x, y + 1, 10, 10, 3)
    ctx.fill()
    ctx.fillStyle = C.soft
    ctx.fillText(label, x + 14, y)
    x += w + 12
  }
  y += 16

  if (summary.weeks.length <= 6) {
    y += 6
    x = PAD
    summary.weeks.forEach((week, index) => {
      if (week.score.ratio === null) return
      const tag = `S${index + 1} `
      const value = `${Math.round(week.score.ratio * 100)}%`
      ctx.font = font(500, 11.5)
      const tagW = ctx.measureText(tag).width
      ctx.font = font(700, 11.5)
      const w = tagW + ctx.measureText(value).width
      if (x + w > PAD + INNER) {
        x = PAD
        y += 16
      }
      ctx.font = font(500, 11.5)
      ctx.fillStyle = C.soft
      ctx.fillText(tag, x, y)
      ctx.font = font(700, 11.5)
      ctx.fillStyle = C.ink
      ctx.fillText(value, x + tagW, y)
      x += w + 10
    })
    y += 16
  }
  return y
}

async function loadFonts() {
  if (!document.fonts) return
  await Promise.all(
    [font(600, 25, DISPLAY), font(500, 15.5, DISPLAY), font(400, 12), font(500, 12), font(600, 12), font(700, 12)].map((spec) =>
      document.fonts.load(spec).catch(() => []),
    ),
  )
}

/** Devuelve la tarjeta lista como PNG. */
export async function summaryCardImage(summary: PeriodSummary): Promise<Blob> {
  await loadFonts()
  const measure = document.createElement('canvas').getContext('2d')!
  const height = Math.max(MIN_HEIGHT, layout(measure, summary, MIN_HEIGHT))
  const canvas = document.createElement('canvas')
  canvas.width = WIDTH * SCALE
  canvas.height = Math.ceil(height * SCALE)
  const ctx = canvas.getContext('2d')!
  ctx.scale(SCALE, SCALE)
  layout(ctx, summary, height)
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('No se pudo armar la imagen'))), 'image/png'),
  )
}
