/**
 * Dibuja la tarjeta del resumen en un canvas, para compartirla como imagen.
 * La paleta es fija (la del modo oscuro, no sigue el tema): es una imagen que se manda por chat.
 */
import { formatRange, parseISODate } from '../domain/dates'
import { cardCopy, GOOD_DAY, type CardCopy, type PeriodSummary } from '../domain/summary'

const WIDTH = 360
const SCALE = 3
const PAD = 26
const INNER = WIDTH - PAD * 2
const MIN_HEIGHT = 600

const C = {
  bg: '#0e0d0c',
  ink: '#f4efe8',
  soft: '#a8a29a',
  line: '#2e2b28',
  box: '#1c1a18',
  done: '#bcd3a0',
  good: '#8fb27a',
  partial: '#e8cf92',
  failed: '#e5a48d',
  skipped: '#9c968e',
  train: '#f4efe8',
}

const UI = '"Inter Variable", system-ui, sans-serif'
const DISPLAY = '"Bricolage Grotesque Variable", "Inter Variable", system-ui, sans-serif'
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

  ctx.font = font(800, 25, DISPLAY)
  ctx.fillStyle = C.ink
  y += lines(ctx, copy.title, PAD, y, INNER, 29) + 16

  // Anillo con lo que se comió: qué tan parecido al plan. Las salteadas van aparte, más abajo.
  const eaten = summary.eaten.count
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
    const sweep = (count / eaten) * Math.PI * 2
    ctx.strokeStyle = color
    ctx.beginPath()
    ctx.arc(cx, cy, 46, start + 0.02, start + sweep - 0.02)
    ctx.stroke()
    start += sweep
  }
  const number = copy.percent === null ? '–' : String(copy.percent)
  ctx.font = font(800, 34, DISPLAY)
  const numberWidth = ctx.measureText(number).width
  ctx.font = font(800, 16, DISPLAY)
  const signWidth = copy.percent === null ? 0 : ctx.measureText('%').width + 1
  const left = cx - (numberWidth + signWidth) / 2
  ctx.fillStyle = C.ink
  ctx.font = font(800, 34, DISPLAY)
  ctx.fillText(number, left, cy - 18)
  if (signWidth) {
    ctx.font = font(800, 16, DISPLAY)
    ctx.fillText('%', left + numberWidth + 1, cy - 1)
  }

  const textX = PAD + 128
  const textW = INNER - 128
  ctx.font = font(600, 16)
  const strong = wrap(ctx, 'parecido al plan', textW)
  ctx.font = font(400, 13.5)
  const detail = [
    ...wrap(ctx, `en las ${eaten} ${eaten === 1 ? 'comida que hice' : 'comidas que hice'}`, textW),
    ...wrap(ctx, 'Lo parecido cuenta la mitad', textW),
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

  // Conteos de lo que se comió.
  const counts: [number, string, string][] = [
    [score.counts.done, 'Como el plan', C.done],
    [score.counts.partial, 'Parecido', C.partial],
    [score.counts.failed, 'Comí otra cosa', C.failed],
  ]
  const columns = 3
  const countW = (INNER - 8 * (columns - 1)) / columns
  ctx.font = font(500, 11.5)
  const labelLines = counts.map(([, label]) => wrap(ctx, label, countW - 33))
  const countH = 40 + Math.max(...labelLines.map((entry) => entry.length)) * 14 + 6
  const startY = y
  counts.forEach(([value, , color], index) => {
    const x = PAD + (index % columns) * (countW + 8)
    const y = startY + Math.floor(index / columns) * (countH + 8)
    ctx.strokeStyle = C.line
    ctx.lineWidth = 1
    box(ctx, x + 0.5, y + 0.5, countW - 1, countH - 1, 14)
    ctx.stroke()
    ctx.fillStyle = C.ink
    ctx.font = font(800, 22, DISPLAY)
    ctx.fillText(String(value), x + 10, y + 9)
    ctx.fillStyle = color
    ctx.beginPath()
    ctx.arc(x + 14, y + 46, 4, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = C.soft
    ctx.font = font(500, 11.5)
    labelLines[index]!.forEach((line, row) => ctx.fillText(line, x + 23, y + 40 + row * 14))
  })
  const countRows = Math.ceil(counts.length / columns)
  y += countRows * countH + (countRows - 1) * 8 + 8

  // Salteadas: otra pregunta (¿hice las comidas?), con su propio número.
  if (score.logged) {
    const { count, logged, top } = summary.skipped
    const value = `${count} de ${logged}`
    const label = count ? (count === 1 ? 'comida salteada' : 'comidas salteadas') : 'comidas salteadas · hice todas'
    const sub = top ? `Sobre todo ${top.label.toLowerCase()} (${top.count})` : ''
    ctx.font = font(600, 16)
    const valueW = ctx.measureText(value).width
    const boxH = sub ? 54 : 36
    ctx.fillStyle = C.box
    box(ctx, PAD, y, INNER, boxH, 12)
    ctx.fill()
    ctx.fillStyle = C.skipped
    ctx.beginPath()
    ctx.arc(PAD + 14, y + 18, 4, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = C.ink
    ctx.fillText(value, PAD + 24, y + 9)
    ctx.fillStyle = C.soft
    ctx.font = font(400, 12)
    ctx.fillText(label, PAD + 24 + valueW + 8, y + 12)
    if (sub) ctx.fillText(sub, PAD + 24, y + 31)
    y += boxH
  }
  y += 20

  y = summary.dates.length <= 14 ? dayBars(ctx, summary, y) : calendar(ctx, summary, y)
  y += 20

  // Hábitos: los que el plan tiene.
  const habits: { value: string; label: string }[] = []
  if (summary.water) {
    const liters = summary.water.liters.toLocaleString('es-AR')
    habits.push({ value: `${summary.water.met}/${summary.water.days}`, label: `días con ${liters} L de agua` })
  }
  if (summary.supplements) {
    habits.push({ value: `${summary.supplements.complete}/${summary.supplements.days}`, label: 'días con suplementos' })
  }
  if (habits.length) {
    const habitW = (INNER - 8 * (habits.length - 1)) / habits.length
    ctx.font = font(400, 12)
    const habitLabels = habits.map((habit) => wrap(ctx, habit.label, habitW - 20))
    const habitH = Math.max(...habitLabels.map((label) => 30 + label.length * 15)) + 10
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
    })
    y += habitH + 8
  }
  if (summary.water?.stats) {
    const { avgMl, minMl, maxMl } = summary.water.stats
    const fmt = (ml: number) => (Math.round(ml / 10) / 100).toLocaleString('es-AR')
    const value = `${fmt(avgMl)} L`
    ctx.font = font(600, 16)
    const valueW = ctx.measureText(value).width
    ctx.fillStyle = C.box
    box(ctx, PAD, y, INNER, 54, 12)
    ctx.fill()
    ctx.fillStyle = C.ink
    ctx.fillText(value, PAD + 10, y + 9)
    ctx.fillStyle = C.soft
    ctx.font = font(400, 12)
    ctx.fillText('de agua por día, en promedio', PAD + 10 + valueW + 8, y + 12)
    ctx.fillText(`Mínimo ${fmt(minMl)} L · máximo ${fmt(maxMl)} L`, PAD + 10, y + 31)
    y += 54 + 8
  }
  y += trainingBlock(ctx, summary, copy.training, y) + 20

  if (copy.note) {
    ctx.font = font(600, 15.5, DISPLAY)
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

/** Entrenamientos: el conteo y, debajo, un círculo por día (lleno = entrené), una fila por semana. */
function trainingBlock(ctx: Ctx, summary: PeriodSummary, copy: CardCopy['training'], y: number): number {
  const top = y
  const left = PAD + 10
  const inner = INNER - 20
  ctx.textBaseline = 'top'
  ctx.font = font(600, 16)
  const valueW = ctx.measureText(copy.value).width
  ctx.font = font(400, 12)
  const inline = ctx.measureText(copy.label).width <= inner - valueW - 8
  const labelLines = inline ? [] : wrap(ctx, copy.label, inner)
  const head = inline ? 28 : 28 + labelLines.length * 15
  const weeks = summary.weeks.map((week) => week.dates)
  const multi = weeks.length > 1
  const tag = multi ? 26 : 0
  const slot = (inner - tag) / 7
  const d = multi ? (weeks.length <= 4 ? 16 : weeks.length <= 8 ? 12 : 9) : Math.min(26, slot - 6)
  const pitch = d + (multi ? 6 : 0)
  const letters = ['L', 'M', 'M', 'J', 'V', 'S', 'D']
  const trained = new Set(summary.days.filter((day) => day.trained).map((day) => day.date))
  const lettersH = 16
  const gridH = weeks.length * pitch
  const height = 10 + head + (multi ? lettersH : 0) + gridH + (multi ? 0 : lettersH) + 10

  ctx.fillStyle = C.box
  box(ctx, PAD, top, INNER, height, 12)
  ctx.fill()
  ctx.fillStyle = C.ink
  ctx.font = font(600, 16)
  ctx.fillText(copy.value, left, top + 9)
  ctx.fillStyle = C.soft
  ctx.font = font(400, 12)
  if (inline) ctx.fillText(copy.label, left + valueW + 8, top + 12)
  else labelLines.forEach((line, row) => ctx.fillText(line, left, top + 30 + row * 15))

  const drawLetters = (at: number) => {
    ctx.font = font(600, 10)
    ctx.fillStyle = C.soft
    ctx.textAlign = 'center'
    letters.forEach((letter, column) => {
      // Con una sola semana parcial, solo las letras de los días que hay.
      if (multi || weeks[0]!.some((date) => (parseISODate(date).getDay() + 6) % 7 === column)) {
        ctx.fillText(letter, left + tag + column * slot + slot / 2, at)
      }
    })
    ctx.textAlign = 'left'
  }
  let gy = top + 10 + head
  if (multi) {
    drawLetters(gy)
    gy += lettersH
  }
  weeks.forEach((dates, row) => {
    const rowY = gy + row * pitch
    if (multi) {
      ctx.font = font(600, 10)
      ctx.fillStyle = C.soft
      ctx.fillText(`S${row + 1}`, left, rowY + d / 2 - 6)
    }
    for (const date of dates) {
      const column = (parseISODate(date).getDay() + 6) % 7
      const cx = left + tag + column * slot + slot / 2
      const cy = rowY + d / 2
      ctx.beginPath()
      if (trained.has(date)) {
        ctx.fillStyle = C.train
        ctx.arc(cx, cy, d / 2, 0, Math.PI * 2)
        ctx.fill()
      } else {
        ctx.strokeStyle = C.line
        ctx.lineWidth = 1.5
        ctx.arc(cx, cy, d / 2 - 0.75, 0, Math.PI * 2)
        ctx.stroke()
      }
    }
  })
  if (!multi) drawLetters(gy + gridH + 4)
  return height
}

/** Hasta dos semanas: una barra por día, apilada por estado. */
function dayBars(ctx: Ctx, summary: PeriodSummary, y: number): number {
  const count = summary.days.length
  const gap = count > 7 ? 4 : 7
  const w = (INNER - gap * (count - 1)) / count
  const area = 74
  summary.days.forEach(({ date, score }, index) => {
    const x = PAD + index * (w + gap)
    if (score.total) {
      const full = (score.logged / score.total) * area
      ctx.fillStyle = C.line
      box(ctx, x, y + area - Math.max(full, 6), w, Math.max(full, 6), [7, 7, 3, 3])
      ctx.fill()
      if (score.logged) {
        ctx.save()
        box(ctx, x, y + area - full, w, full, [7, 7, 3, 3])
        ctx.clip()
        let bottom = y + area
        for (const [n, color] of [
          [score.counts.done, C.done],
          [score.counts.partial, C.partial],
          [score.counts.failed, C.failed],
          [score.counts.skipped, C.skipped],
        ] as const) {
          const h = (n / score.logged) * full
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
  })
  return y + area + 20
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
  summary.days.forEach(({ score }, index) => {
    const slot = lead + index
    ctx.fillStyle = color(score.ratio)
    box(ctx, PAD + (slot % 7) * (cell + gap), y + Math.floor(slot / 7) * (cell + gap), cell, cell, cell / 4)
    ctx.fill()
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
    [font(800, 25, DISPLAY), font(600, 15.5, DISPLAY), font(400, 12), font(500, 12), font(600, 12), font(700, 12)].map((spec) =>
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
