import { afterEach, describe, expect, it, vi } from 'vitest'
import { planFromExtraction } from '../src/domain/parsing'
import { MAX_TEXT_CHARS, normalizePlanText, stripContactLines } from '../src/domain/planText'
import { DEFAULT_CLAUDE_MODEL, handleParsePlan, type Ai } from '../worker/parse-plan'

const document = 'Desayuno: elegir una opción. '.repeat(10)
const section = { title: 'Base', rule: 'Elegí 1', options: ['pan'] }

const answers = [
  { groups: [{ names: ['Desayuno'], sections: [section], dessert: [] }] },
  { perDay: 1, sections: [section] },
  { waterLiters: 2, notes: [] },
]

function answerFor(input: Record<string, unknown>) {
  const format = input.response_format as { json_schema: { schema: { properties: object } } }
  const keys = Object.keys(format.json_schema.schema.properties)
  return answers[keys.includes('groups') ? 0 : keys.includes('perDay') ? 1 : 2]!
}

const fakeAi = (overrides: Partial<Ai> = {}): Ai => ({
  run: vi.fn(async (_model, input) => ({ response: answerFor(input) })),
  ...overrides,
})

function request(fields: Record<string, string | File>, headers: Record<string, string> = {}) {
  const form = new FormData()
  for (const [key, value] of Object.entries(fields)) form.set(key, value)
  return new Request('https://app.test/api/parse-plan', { method: 'POST', body: form, headers })
}

const post = (ai: Ai | undefined, req: Request) => handleParsePlan(req, { AI: ai })

describe('POST /api/parse-plan', () => {
  it('arma el plan desde texto', async () => {
    const response = await post(fakeAi(), request({ text: document }))
    expect(response.status).toBe(200)
    const body = (await response.json()) as { plan: { meals: { name: string }[] }; sourceText: string }
    expect(body.plan.meals.map((meal) => meal.name)).toEqual(['Desayuno', 'Colación'])
    expect(body.sourceText).toBe(document.trim())
  })

  it('no manda a la IA las líneas de contacto o identidad', async () => {
    const ai = fakeAi()
    const letterhead =
      'Ana Ejemplo\nLic. en Nutrición\nTel.: 11 0000-0000\nPaciente: Persona Prueba\nmail@ejemplo.test\n'
    expect((await post(ai, request({ text: letterhead + document }))).status).toBe(200)
    const sent = JSON.stringify(vi.mocked(ai.run).mock.calls)
    for (const secret of ['Ana Ejemplo', '0000-0000', 'Persona Prueba', 'mail@ejemplo']) {
      expect(sent).not.toContain(secret)
    }
    expect(sent).toContain('Desayuno')
  })

  it('lee respuestas en formato chat', async () => {
    const ai = fakeAi({
      run: vi.fn(async (_model, input) => ({
        choices: [{ message: { content: JSON.stringify(answerFor(input)) } }],
      })),
    })
    expect((await post(ai, request({ text: document }))).status).toBe(200)
  })

  it('convierte viñetas de Word y une renglones cortados', () => {
    const raw = 'Proteínas\r\n Carne magra, cuadril,\r\nPeceto o paleta (sin\r\ngrasa)\r\n• Pollo\r\nFormas de preparación'
    expect(normalizePlanText(raw)).toBe(
      'Proteínas\n- Carne magra, cuadril, Peceto o paleta (sin grasa)\n- Pollo\nFormas de preparación',
    )
  })

  it('junta las colaciones que llegan una por sección', () => {
    const one = (option: string) => ({ title: option, rule: '', options: [option] })
    const plan = planFromExtraction(
      { snacks: { perDay: 2, sections: [one('Fruta'), one('Huevo'), one('Barra')] } },
      'x',
      '2026-01-01',
    )
    expect(plan.meals[0]?.sections).toEqual([{ title: 'Opciones', rule: 'Elegí 1', options: ['Fruta', 'Huevo', 'Barra'] }])
  })

  describe('infusión mezclada con la base', () => {
    const sectionsOf = (sections: object[]) =>
      planFromExtraction({ mealGroups: { groups: [{ names: ['Desayuno'], sections, dessert: [] }] } }, 'x', '2026-01-01')
        .meals[0]!.sections
    const mixed = {
      title: 'Infusión + base',
      rule: 'Elegí 1',
      options: ['Infusión + 1 tostada + Proteína Elección', 'Infusión + + 20 g de avena + proteína a elección', 'Infusión + pancake + 1 huevo'],
    }
    const base = { title: 'Base', rule: 'Elegí 1', options: ['1 tostada', '20 g de avena', 'pancake + 1 huevo'] }
    const protein = { title: 'Proteína', rule: 'Elegí 1', options: ['Huevo'] }
    const drink = { title: 'Infusión', rule: '', options: ['Té', 'Café'] }

    it('la separa y conserva la sección de infusión del plan', () => {
      expect(sectionsOf([drink, mixed, protein])).toEqual([drink, base, protein])
    })

    it('agrega la infusión si solo figuraba dentro de las opciones', () => {
      expect(sectionsOf([mixed, protein])).toEqual([{ title: 'Infusión', rule: '', options: ['Infusión'] }, base, protein])
    })

    it('no toca un plan ya separado', () => {
      expect(sectionsOf([drink, base, protein])).toEqual([drink, base, protein])
    })

    it('conserva la mención a la proteína si no tiene sección propia', () => {
      expect(sectionsOf([drink, mixed])[1]!.options[0]).toBe('1 tostada + Proteína Elección')
    })
  })

  it('el filtro de contacto no toca alimentos ni cantidades', () => {
    const plan = 'Desayuno\n2 rodajas de pan (50 gr)\nTelitas de arroz: 2 unidades\nCelery: libre'
    expect(stripContactLines(plan)).toBe(plan)
  })

  it('si la IA no encuentra comidas lo dice sin registrar el contenido', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ai = fakeAi({ run: vi.fn(async () => ({ response: {} })) })
    expect((await post(ai, request({ text: document }))).status).toBe(422)
    expect(warn).toHaveBeenCalledWith('parse-plan sin comidas', { caracteres: document.trim().length })
  })

  it('acepta la respuesta como string JSON y reintenta una vez', async () => {
    let failed = false
    const ai = fakeAi({
      run: vi.fn(async (_model, input) => {
        if (!failed) {
          failed = true
          throw new Error("JSON Mode couldn't be met")
        }
        return { response: JSON.stringify(answerFor(input)) }
      }),
    })
    expect((await post(ai, request({ text: document }))).status).toBe(200)
    expect(ai.run).toHaveBeenCalledTimes(4)
  })

  it.each([
    ['texto corto', request({ text: 'hola' }), 422],
    ['texto enorme', request({ text: 'a'.repeat(MAX_TEXT_CHARS + 1) }), 413],
    ['un archivo en lugar de texto', request({ file: new File(['x'], 'a.pdf') }), 422],
    ['otro origen', request({ text: document }, { origin: 'https://otro.test' }), 403],
  ])('rechaza %s sin gastar IA', async (_name, req, status) => {
    const ai = fakeAi()
    expect((await post(ai, req)).status).toBe(status)
    expect(ai.run).not.toHaveBeenCalled()
  })

  it('informa cuota agotada sin reintentar', async () => {
    const ai = fakeAi({
      run: vi.fn(async () => {
        throw new Error('3036: you have used up your daily free allocation of 10,000 neurons')
      }),
    })
    expect((await post(ai, request({ text: document }))).status).toBe(429)
    expect(ai.run).toHaveBeenCalledTimes(3)
  })

  it('devuelve error claro si la IA falla o falta el binding', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const ai = fakeAi({ run: vi.fn(async () => ({ response: 'no es json' })) })
    expect((await post(ai, request({ text: document }))).status).toBe(502)
    expect((await post(undefined, request({ text: document }))).status).toBe(500)
  })
})

describe('con ANTHROPIC_API_KEY', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function stubClaude(reply: (body: Record<string, any>) => { status?: number; body: object }) {
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const result = reply(JSON.parse(String(init?.body)))
      return Response.json(result.body, { status: result.status ?? 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }
  const message = (body: Record<string, any>, stop_reason = 'end_turn') => ({
    body: {
      type: 'message',
      role: 'assistant',
      stop_reason,
      content: [
        { type: 'thinking', thinking: '', signature: 'x' },
        {
          type: 'text',
          text: JSON.stringify(answerFor({ response_format: { json_schema: { schema: body.output_config.format.schema } } })),
        },
      ],
    },
  })
  const postClaude = (ai?: Ai, vars: { CLAUDE_MODEL?: string; CLAUDE_EFFORT?: string } = {}) =>
    handleParsePlan(request({ text: document }), { AI: ai, ANTHROPIC_API_KEY: 'prueba', ...vars })

  /** Responde la lista de modelos y anota modelo y esfuerzo de cada pedido. */
  function stubModels(ids: string[] | null, rejects: string[] = []) {
    const used: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: unknown, init?: RequestInit) => {
      if (String(url).includes('/v1/models')) {
        if (!ids) return Response.json({ type: 'error', error: { type: 'permission_error', message: 'no' } }, { status: 403 })
        return Response.json({ data: ids.map((id) => ({ id, type: 'model' })), has_more: false })
      }
      const body = JSON.parse(String(init?.body))
      used.push(`${body.model} ${body.output_config.effort}`)
      if (rejects.includes(body.model)) {
        return Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'no' } }, { status: 400 })
      }
      return Response.json(message(body).body)
    }))
    return used
  }
  const NEWER = 'claude-sonnet-9'
  const LIST = ['claude-opus-9', NEWER, DEFAULT_CLAUDE_MODEL]

  it('"sonnet" usa el Sonnet más nuevo, con el esfuerzo pedido', async () => {
    const used = stubModels(LIST)
    expect((await postClaude(undefined, { CLAUDE_MODEL: 'sonnet', CLAUDE_EFFORT: 'high' })).status).toBe(200)
    expect(used).toEqual(Array(3).fill(`${NEWER} high`))
  })

  it('si el más nuevo rechaza el pedido repite con el probado', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const used = stubModels(LIST, [NEWER])
    expect((await postClaude(undefined, { CLAUDE_MODEL: 'sonnet' })).status).toBe(200)
    expect(used.filter((entry) => entry === `${DEFAULT_CLAUDE_MODEL} medium`)).toHaveLength(3)
  })

  it('sin lista de modelos o con un esfuerzo inválido usa los valores por defecto', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const used = stubModels(null)
    expect((await postClaude(undefined, { CLAUDE_MODEL: 'sonnet', CLAUDE_EFFORT: 'medio' })).status).toBe(200)
    expect(used).toEqual(Array(3).fill(`${DEFAULT_CLAUDE_MODEL} medium`))
  })

  it('usa Claude y no Workers AI', async () => {
    const ai = fakeAi()
    const fetchMock = stubClaude((body) => message(body))
    const response = await postClaude(ai)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { plan: { meals: { name: string }[] } }
    expect(body.plan.meals.map((meal) => meal.name)).toEqual(['Desayuno', 'Colación'])
    expect(ai.run).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body)).model).toBe(DEFAULT_CLAUDE_MODEL)
  })

  it.each([
    ['sin crédito', 400, 'invalid_request_error', 'Your credit balance is too low', 402],
    ['clave inválida', 401, 'authentication_error', 'invalid x-api-key', 500],
  ])('avisa: %s', async (_name, status, type, text, expected) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    stubClaude(() => ({ status, body: { type: 'error', error: { type, message: text } } }))
    expect((await postClaude()).status).toBe(expected)
  })

  it('descarta una respuesta cortada', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    stubClaude((body) => message(body, 'max_tokens'))
    expect((await postClaude()).status).toBe(502)
  })
})
