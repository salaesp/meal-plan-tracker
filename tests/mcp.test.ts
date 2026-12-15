import { readdirSync, readFileSync } from 'node:fs'
import { betterAuth } from 'better-auth'
import { testUtils } from 'better-auth/plugins'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { seedPlan } from '../src/data/seedPlan'
import { addSupplement } from '../src/domain/tracking'
import { initialData, parseData } from '../src/store/storage'
import { authOptions, type D1 } from '../worker/auth'
import worker, { type Env } from '../worker/index'
import { callTool, TOOLS, ToolError } from '../worker/mcp'

const ORIGIN = 'http://localhost:5173'
const DATE = '2026-03-02'
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'

let proxy: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1 }>>>
let env: Env

beforeAll(async () => {
  proxy = await getPlatformProxy<{ DB: D1 }>({ persist: false, remoteBindings: false })
  env = {
    DB: proxy.env.DB,
    BETTER_AUTH_SECRET: 'secreto-solo-para-tests-0123456789abcdef',
    BETTER_AUTH_URL: ORIGIN,
    GOOGLE_CLIENT_ID: 'test-client-id',
    GOOGLE_CLIENT_SECRET: 'test-client-secret',
  }
  for (const file of readdirSync('migrations').sort()) {
    const sql = readFileSync(`migrations/${file}`, 'utf8').replace(/^--.*$/gm, '')
    for (const statement of sql.split(';').filter((part) => part.trim())) {
      await env.DB!.prepare(statement).run()
    }
  }
}, 60_000)

afterAll(() => proxy?.dispose())

async function login(email: string) {
  const auth = betterAuth({ ...authOptions(env), plugins: [testUtils()] })
  const { test } = await auth.$context
  const user = await test.saveUser(test.createUser({ email, name: 'Persona de prueba' }))
  return { user, headers: await test.getAuthHeaders({ userId: user.id }) }
}

const call = (path: string, init: RequestInit = {}) => worker.fetch(new Request(`${ORIGIN}${path}`, init), env)

const base64url = (bytes: ArrayBuffer) =>
  btoa(String.fromCharCode(...new Uint8Array(bytes)))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')

async function pkce() {
  const verifier = 'verificador-de-prueba-con-largo-suficiente-0123456789'
  const challenge = base64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)))
  return { verifier, challenge }
}

async function register(extra: Record<string, unknown> = {}) {
  const response = await call('/api/oauth/register', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ redirect_uris: [REDIRECT], client_name: 'Claude', ...extra }),
  })
  expect(response.status).toBe(201)
  return (await response.json()) as { client_id: string; client_secret?: string }
}

/** La confirmación vuelve al cliente con una página que sigue sola (meta refresh), no con un 302. */
async function continued(response: Response): Promise<URL> {
  expect(response.status).toBe(200)
  expect(response.headers.get('location')).toBeNull()
  const html = await response.text()
  const match = /<meta http-equiv="refresh" content="0;url=([^"]+)">/.exec(html)
  expect(match).not.toBeNull()
  return new URL(match![1]!.replace(/&amp;/g, '&'))
}

function authorizeQuery(clientId: string, challenge: string, state = 'estado-1') {
  return new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    redirect_uri: REDIRECT,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    state,
  })
}

/** Registro, autorización con sesión y canje: devuelve los tokens. */
async function connect(headers: Headers) {
  const { client_id } = await register()
  const { verifier, challenge } = await pkce()
  const body = authorizeQuery(client_id, challenge)
  body.set('decision', 'allow')
  const allowed = await call('/api/oauth/authorize', {
    method: 'POST',
    headers: new Headers([...headers, ['origin', ORIGIN], ['content-type', 'application/x-www-form-urlencoded']]),
    body,
  })
  const code = (await continued(allowed)).searchParams.get('code')!
  const token = await call('/api/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id, code_verifier: verifier }),
  })
  expect(token.status).toBe(200)
  return { client_id, ...((await token.json()) as { access_token: string; refresh_token: string }) }
}

let rpcId = 0
async function rpc(token: string, method: string, params: Record<string, unknown> = {}) {
  const response = await call('/api/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method, params }),
  })
  return { status: response.status, body: (await response.json()) as { result?: any; error?: { code: number; message: string } } }
}

async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const { body } = await rpc(token, 'tools/call', { name, arguments: args })
  const { content, isError } = body.result as { content: { text: string }[]; isError: boolean }
  const text = content[0]!.text
  let value: unknown = text
  try {
    value = JSON.parse(text)
  } catch {
    // Texto plano (resumen o error).
  }
  return { isError, value: value as any, text }
}

async function saveData(headers: Headers) {
  const data = addSupplement(initialData(seedPlan, DATE, { mealTimes: {}, onboardedAt: DATE }), DATE, 'vitd', 'Vitamina D')
  const response = await call('/api/data', {
    method: 'PUT',
    headers: new Headers([...headers, ['content-type', 'application/json']]),
    body: JSON.stringify(data),
  })
  expect(response.status).toBe(200)
}

async function storedData(userId: string) {
  const row = (await env.DB!.prepare('select data from user_data where user_id = ?').bind(userId).first()) as { data: string }
  return parseData(row.data)!
}

describe('discovery del OAuth', () => {
  it('publica la metadata del recurso y del servidor de autorización', async () => {
    const resource = (await (await call('/.well-known/oauth-protected-resource')).json()) as Record<string, unknown>
    expect(resource).toMatchObject({ resource: `${ORIGIN}/api/mcp`, authorization_servers: [ORIGIN] })
    const server = (await (await call('/.well-known/oauth-authorization-server')).json()) as Record<string, unknown>
    expect(server).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/api/oauth/authorize`,
      token_endpoint: `${ORIGIN}/api/oauth/token`,
      registration_endpoint: `${ORIGIN}/api/oauth/register`,
      code_challenge_methods_supported: ['S256'],
    })
    expect((await call('/.well-known/otra-cosa')).status).toBe(404)
  })

  it('el MCP sin token responde 401 con la dirección de la metadata', async () => {
    const response = await call('/api/mcp', { method: 'POST', body: '{}' })
    expect(response.status).toBe(401)
    expect(response.headers.get('www-authenticate')).toContain(`resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource"`)
    const invented = await call('/api/mcp', { method: 'POST', headers: { authorization: 'Bearer mpa_inventado' }, body: '{}' })
    expect(invented.status).toBe(401)
  })

  it('HEAD y GET sin token también dan 401 (Gemini CLI busca así la metadata)', async () => {
    for (const method of ['HEAD', 'GET']) {
      const response = await call('/api/mcp', { method })
      expect(response.status).toBe(401)
      expect(response.headers.get('www-authenticate')).toContain('resource_metadata=')
    }
  })
})

describe('registro de clientes', () => {
  it('rechaza direcciones de vuelta inseguras', async () => {
    for (const redirect_uris of [[], ['http://evil.example/cb'], ['javascript:alert(1)']]) {
      const response = await call('/api/oauth/register', { method: 'POST', body: JSON.stringify({ redirect_uris }) })
      expect(response.status).toBe(400)
    }
  })

  it('respeta el método con secreto y lo exige en el canje', async () => {
    const client = await register({ token_endpoint_auth_method: 'client_secret_post', grant_types: ['authorization_code', 'refresh_token'] })
    expect(client.client_secret).toMatch(/^mps_/)
    const response = await call('/api/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: client.client_id, client_secret: 'otro' }),
    })
    expect(response.status).toBe(401)
  })
})

describe('autorización', () => {
  /** Redirección a Google con la cookie de estado de Better Auth; devuelve a dónde vuelve después. */
  async function expectGoogle(response: Response, clientId: string) {
    expect(response.status).toBe(302)
    const location = new URL(response.headers.get('location')!)
    expect(location.origin).toBe('https://accounts.google.com')
    expect(location.searchParams.get('prompt')).toBe('select_account')
    expect(location.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/auth/callback/google`)
    expect(response.headers.getSetCookie().some((cookie) => cookie.startsWith('better-auth.state='))).toBe(true)
    // Better Auth guarda a dónde volver junto al estado; se busca por el client_id del pedido.
    const { results } = (await env.DB!.prepare('select value from verification').all()) as { results: { value: string }[] }
    const saved = results.map((row) => row.value).filter((value) => value.includes(clientId))
    return JSON.parse(saved.at(-1)!) as { callbackURL: string; errorURL: string }
  }

  it('sin sesión manda a elegir la cuenta en Google y vuelve al mismo pedido', async () => {
    const { client_id } = await register()
    const { challenge } = await pkce()
    const query = authorizeQuery(client_id, challenge)
    const back = await expectGoogle(await call(`/api/oauth/authorize?${query}`), client_id)
    expect(back.callbackURL).toBe(`/api/oauth/authorize?${query}`)
    expect(back.errorURL).toBe(`/api/oauth/authorize?${query}&ingreso=error`)
  })

  it('con una sesión vieja de la app también pasa por Google', async () => {
    const { user, headers } = await login('vieja@example.com')
    const { createdAt } = (await env.DB!.prepare('select createdAt from session where userId = ?').bind(user.id).first()) as {
      createdAt: string | number
    }
    const dayBefore = new Date(new Date(createdAt).getTime() - 24 * 60 * 60 * 1000)
    await env.DB!.prepare('update session set createdAt = ? where userId = ?')
      .bind(typeof createdAt === 'number' ? dayBefore.getTime() : dayBefore.toISOString(), user.id)
      .run()
    // Sigue siendo una sesión válida para la app…
    expect((await call('/api/mcp/connections', { headers })).status).toBe(200)
    // …pero para conectar se vuelve a elegir la cuenta en Google.
    const { client_id } = await register()
    const { challenge } = await pkce()
    await expectGoogle(await call(`/api/oauth/authorize?${authorizeQuery(client_id, challenge)}`, { headers }), client_id)
  })

  it('si Google no completa el ingreso, ofrece reintentar o cancelar sin bucle', async () => {
    const { client_id } = await register()
    const { challenge } = await pkce()
    const query = authorizeQuery(client_id, challenge, 'abc')
    const response = await call(`/api/oauth/authorize?${query}&ingreso=error&error=access_denied`)
    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('No se completó el ingreso con Google')
    expect(html).toContain(`href="/api/oauth/authorize?${query.toString().replace(/&/g, '&amp;')}"`)
    expect(html).toContain('https://claude.ai/api/mcp/auth_callback?error=access_denied&amp;state=abc')
  })

  it('con sesión pide confirmación y no acepta el POST de otro sitio', async () => {
    const { headers } = await login('confirma@example.com')
    const { client_id } = await register()
    const { challenge } = await pkce()
    const page = await call(`/api/oauth/authorize?${authorizeQuery(client_id, challenge)}`, { headers })
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('¿Conectar Claude?')
    expect(html).toContain('claude.ai')
    expect(page.headers.get('x-frame-options')).toBe('DENY')
    expect(page.headers.get('content-security-policy')).toContain("form-action 'self';")

    const body = authorizeQuery(client_id, challenge)
    body.set('decision', 'allow')
    const forged = await call('/api/oauth/authorize', {
      method: 'POST',
      headers: new Headers([...headers, ['origin', 'https://evil.example']]),
      body,
    })
    expect(forged.status).toBe(403)
  })

  it('Gemini: vuelve a su dirección con una página, no con un 302 que form-action corta', async () => {
    const { headers } = await login('gemini@example.com')
    const id = 'user_bound_custom-mcp-f6962d94131d364bfa97921e'
    const hosts = ['oauth-redirect-sandbox', 'oauth-redirect-test', 'oauth-redirect']
    const uris = ['r', 'a'].flatMap((kind) => hosts.map((host) => `https://${host}.googleusercontent.com/${kind}/${id}`))
    const response = await call('/api/oauth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ redirect_uris: uris, client_name: 'Google', token_endpoint_auth_method: 'client_secret_basic' }),
    })
    expect(response.status).toBe(201)
    const { client_id, client_secret } = (await response.json()) as { client_id: string; client_secret: string }
    const { verifier, challenge } = await pkce()
    const body = authorizeQuery(client_id, challenge, 'estado-gemini')
    body.set('redirect_uri', uris[2]!)
    body.set('decision', 'allow')
    const allowed = await call('/api/oauth/authorize', { method: 'POST', headers: new Headers([...headers, ['origin', ORIGIN]]), body })
    const back = await continued(allowed)
    expect(`${back.origin}${back.pathname}`).toBe(uris[2])
    expect(back.searchParams.get('state')).toBe('estado-gemini')

    const token = await call('/api/oauth/token', {
      method: 'POST',
      headers: { authorization: `Basic ${btoa(`${client_id}:${client_secret}`)}`, 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code: back.searchParams.get('code')!,
        redirect_uri: uris[2]!,
        code_verifier: verifier,
      }),
    })
    expect(token.status).toBe(200)
  })

  it('si la sesión venció al confirmar, vuelve a empezar sin redirigir el formulario', async () => {
    const { client_id } = await register()
    const { challenge } = await pkce()
    const body = authorizeQuery(client_id, challenge)
    body.set('decision', 'allow')
    const response = await call('/api/oauth/authorize', { method: 'POST', headers: { origin: ORIGIN }, body })
    const back = await continued(response)
    expect(back.pathname).toBe('/api/oauth/authorize')
    expect(back.searchParams.has('decision')).toBe(false)
  })

  it('cancelar vuelve con access_denied', async () => {
    const { headers } = await login('cancela@example.com')
    const { client_id } = await register()
    const { challenge } = await pkce()
    const body = authorizeQuery(client_id, challenge, 'xyz')
    body.set('decision', 'deny')
    const response = await call('/api/oauth/authorize', { method: 'POST', headers: new Headers([...headers, ['origin', ORIGIN]]), body })
    const location = await continued(response)
    expect(location.searchParams.get('error')).toBe('access_denied')
    expect(location.searchParams.get('state')).toBe('xyz')
  })

  it('valida cliente, dirección de vuelta y PKCE', async () => {
    const { headers } = await login('valida@example.com')
    const { client_id } = await register()
    const { challenge } = await pkce()
    const wrongRedirect = authorizeQuery(client_id, challenge)
    wrongRedirect.set('redirect_uri', 'https://evil.example/cb')
    expect((await call(`/api/oauth/authorize?${wrongRedirect}`, { headers })).status).toBe(400)
    const noPkce = authorizeQuery(client_id, challenge)
    noPkce.delete('code_challenge')
    expect((await call(`/api/oauth/authorize?${noPkce}`, { headers })).status).toBe(400)
    expect((await call(`/api/oauth/authorize?${authorizeQuery('mpc_no-existe', challenge)}`, { headers })).status).toBe(400)
  })

  it('el código sirve una sola vez y solo con el verificador correcto', async () => {
    const { headers } = await login('codigo@example.com')
    const { client_id } = await register()
    const { verifier, challenge } = await pkce()
    const body = authorizeQuery(client_id, challenge)
    body.set('decision', 'allow')
    const allowed = await call('/api/oauth/authorize', { method: 'POST', headers: new Headers([...headers, ['origin', ORIGIN]]), body })
    const location = await continued(allowed)
    expect(location.searchParams.get('state')).toBe('estado-1')
    const code = location.searchParams.get('code')!
    const exchange = (code_verifier: string) =>
      call('/api/oauth/token', {
        method: 'POST',
        body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT, client_id, code_verifier }),
      })
    // Un verificador equivocado consume el código igual: hay que volver a empezar.
    expect((await exchange('otro-verificador')).status).toBe(400)
    expect((await exchange(verifier)).status).toBe(400)
  })
})

describe('tokens y conexiones', () => {
  it('renovar rota los dos tokens; desconectar corta todo', async () => {
    const { headers } = await login('renueva@example.com')
    const first = await connect(headers)
    expect((await rpc(first.access_token, 'ping')).status).toBe(200)

    const refreshed = await call('/api/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: first.refresh_token, client_id: first.client_id }),
    })
    const second = (await refreshed.json()) as { access_token: string; refresh_token: string }
    expect((await rpc(first.access_token, 'ping')).status).toBe(401)
    expect((await rpc(second.access_token, 'ping')).status).toBe(200)

    const list = (await (await call('/api/mcp/connections', { headers })).json()) as { connections: { id: string; name: string }[] }
    expect(list.connections).toHaveLength(1)
    expect(list.connections[0]!.name).toBe('Claude')

    const other = await login('otra-persona@example.com')
    await call(`/api/mcp/connections?id=${list.connections[0]!.id}`, { method: 'DELETE', headers: other.headers })
    expect((await rpc(second.access_token, 'ping')).status).toBe(200)

    await call(`/api/mcp/connections?id=${list.connections[0]!.id}`, { method: 'DELETE', headers })
    expect((await rpc(second.access_token, 'ping')).status).toBe(401)
    const again = await call('/api/oauth/token', {
      method: 'POST',
      body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: second.refresh_token, client_id: first.client_id }),
    })
    expect(again.status).toBe(400)
  })

  it('las conexiones exigen sesión', async () => {
    expect((await call('/api/mcp/connections')).status).toBe(401)
  })
})

describe('protocolo MCP', () => {
  it('initialize, ping, lista de herramientas y notificaciones', async () => {
    const { headers } = await login('protocolo@example.com')
    const { access_token } = await connect(headers)
    const init = await rpc(access_token, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test' } })
    expect(init.body.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} } })
    const unknownVersion = await rpc(access_token, 'initialize', { protocolVersion: '1999-01-01' })
    expect(unknownVersion.body.result.protocolVersion).toBe('2025-11-25')

    const list = await rpc(access_token, 'tools/list')
    const names = (list.body.result.tools as { name: string }[]).map((entry) => entry.name)
    expect(names).toEqual(TOOLS.map((entry) => entry.name))

    const notification = await call('/api/mcp', {
      method: 'POST',
      headers: { authorization: `Bearer ${access_token}` },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    })
    expect(notification.status).toBe(202)
    expect((await rpc(access_token, 'resources/list')).body.error?.code).toBe(-32601)
    expect((await call('/api/mcp', { method: 'GET', headers: { authorization: `Bearer ${access_token}` } })).status).toBe(405)
  })

  it('sin datos guardados lo dice', async () => {
    const { headers } = await login('vacio@example.com')
    const { access_token } = await connect(headers)
    const result = await tool(access_token, 'get_day', { date: DATE })
    expect(result.isError).toBe(true)
    expect(result.text).toContain('abrí la app')
  })
})

describe('herramientas', () => {
  it('lee y carga el día con las funciones de la app', async () => {
    const { user, headers } = await login('carga@example.com')
    await saveData(headers)
    const { access_token } = await connect(headers)

    const before = await tool(access_token, 'get_day', { date: DATE })
    expect(before.isError).toBe(false)
    expect(before.value.plan.id).toBe(seedPlan.id)
    expect(before.value.meals.map((meal: { key: string }) => meal.key)).toContain('cena')
    expect(before.value.supplements).toEqual([{ id: 'vitd', name: 'Vitamina D', taken: false }])

    const cena = await tool(access_token, 'set_meal_status', {
      date: DATE,
      meal: 'Cena',
      status: 'partial',
      note: 'Sin postre',
      context: { hunger: 'mucha', place: 'Casa' },
    })
    expect(cena.value).toMatchObject({ key: 'cena', status: 'partial', note: 'Sin postre', context: { hunger: 'Mucha', place: 'Casa' } })

    expect((await tool(access_token, 'add_water', { date: DATE, ml: 500 })).value).toEqual({ ml: 500, goalMl: 2000 })
    expect((await tool(access_token, 'add_water', { date: DATE, ml: 250 })).value.ml).toBe(750)
    expect((await tool(access_token, 'set_water', { date: DATE, ml: 1500 })).value.ml).toBe(1500)

    const pizza = await tool(access_token, 'add_meal', { date: DATE, name: 'Pizza', status: 'failed', time: '22:15', note: 'Con amigos' })
    expect(pizza.value).toMatchObject({ name: 'Pizza', kind: 'agregada', status: 'failed', time: '22:15', note: 'Con amigos' })

    await tool(access_token, 'set_supplement_taken', { date: DATE, supplement: 'vitamina d', taken: true })
    await tool(access_token, 'set_trained', { date: DATE, trained: true })

    const after = await tool(access_token, 'get_day', { date: DATE })
    expect(after.value.supplements[0].taken).toBe(true)
    expect(after.value.trained).toBe(true)
    expect(after.value.score.logged).toBe(2)

    // Lo guardado lleva las marcas de cambio por parte, para fusionar con los dispositivos.
    const stored = await storedData(user.id)
    const day = stored.days[DATE]!
    expect(day.items.cena?.status).toBe('partial')
    expect(day.changedAt?.['item:cena']).toBeGreaterThan(0)
    expect(day.changedAt?.waterMl).toBeGreaterThan(0)

    // Repetir lo mismo no cambia nada.
    const sameAgain = await tool(access_token, 'set_trained', { date: DATE, trained: true })
    expect(sameAgain.value.trained).toBe(true)

    const removed = await tool(access_token, 'remove_added_meal', { date: DATE, meal: 'pizza' })
    expect(removed.value.removed).toBe('Pizza')
    const cleared = await tool(access_token, 'set_meal_status', { date: DATE, meal: 'cena', status: 'clear' })
    expect(cleared.value.status).toBeNull()

    const summary = await tool(access_token, 'get_summary', { from: DATE, to: DATE })
    expect(summary.text).toContain('Seguimiento')
    const days = await tool(access_token, 'list_days', { from: DATE, to: '2026-03-03' })
    expect(days.value.days).toHaveLength(2)
    expect(days.value.days[0]).toMatchObject({ date: DATE, waterMl: 1500, supplementsTaken: 1, trained: true })
    const plan = await tool(access_token, 'get_plan', { date: DATE })
    expect(plan.value.meals.length).toBe(seedPlan.meals.length)
  })

  it('suplementos: agregar y dejar', async () => {
    const { headers } = await login('suple@example.com')
    await saveData(headers)
    const { access_token } = await connect(headers)
    const added = await tool(access_token, 'add_supplement', { name: 'Creatina', since: DATE })
    expect(added.value.name).toBe('Creatina')
    expect((await tool(access_token, 'add_supplement', { name: 'creatina', since: DATE })).value.alreadyExists).toBe(true)
    const removed = await tool(access_token, 'remove_supplement', { supplement: 'Creatina', from: '2026-03-05' })
    expect(removed.value.removed).toBe('Creatina')
    const later = await tool(access_token, 'get_day', { date: '2026-03-06' })
    expect(later.value.supplements.map((entry: { name: string }) => entry.name)).toEqual(['Vitamina D'])
  })

  it('errores claros para datos inválidos', async () => {
    const { headers } = await login('errores@example.com')
    await saveData(headers)
    const { access_token } = await connect(headers)
    const cases: [string, Record<string, unknown>, string][] = [
      ['set_meal_status', { date: DATE, meal: 'brunch', status: 'done' }, 'No hay una comida'],
      ['set_meal_status', { date: DATE, meal: 'cena', status: 'excelente' }, '"status"'],
      ['set_meal_status', { date: DATE, meal: 'cena' }, 'al menos'],
      ['set_meal_status', { date: '2999-01-01', meal: 'cena', status: 'done' }, 'día futuro'],
      ['set_meal_status', { date: '2026-02-30', meal: 'cena', status: 'done' }, 'YYYY-MM-DD'],
      ['set_meal_status', { date: DATE, meal: 'cena', context: { hunger: 'Feroz' } }, 'admite'],
      ['add_water', { date: DATE, ml: 2.5 }, 'entero'],
      ['add_meal', { date: DATE, name: 'Algo', status: 'done', time: '25:00' }, 'HH:MM'],
      ['set_supplement_taken', { date: DATE, supplement: 'Hierro', taken: true }, 'No hay un suplemento'],
      ['list_days', { from: '2026-01-01', to: '2026-12-31' }, 'como mucho'],
    ]
    for (const [name, args, message] of cases) {
      const result = await tool(access_token, name, args)
      expect(result.isError, name).toBe(true)
      expect(result.text, name).toContain(message)
    }
    expect((await rpc(access_token, 'tools/call', { name: 'no_existe' })).body.error?.code).toBe(-32602)
  })
})

describe('escritura concurrente', () => {
  it('relee y reintenta si otro dispositivo guardó en el medio', async () => {
    const data = JSON.stringify(initialData(seedPlan, DATE, { mealTimes: {}, onboardedAt: DATE }))
    const updates = vi.fn()
    let calls = 0
    const db = {
      prepare: (query: string) => ({
        bind: () => ({
          first: async () => ({ data, updated_at: 1 }),
          run: async () => {
            updates(query)
            calls += 1
            return { meta: { changes: calls === 1 ? 0 : 1 } }
          },
        }),
      }),
      batch: async () => [],
      exec: async () => undefined,
    } as unknown as D1
    const water = TOOLS.find((entry) => entry.name === 'add_water')!
    await callTool(db, 'u', water, { date: DATE, ml: 250 }, DATE)
    expect(updates).toHaveBeenCalledTimes(2)

    calls = -10
    const always = { ...db, prepare: (query: string) => ({ bind: () => ({ first: async () => ({ data, updated_at: 1 }), run: async () => (updates(query), { meta: { changes: 0 } }) }) }) } as unknown as D1
    await expect(callTool(always, 'u', water, { date: DATE, ml: 250 }, DATE)).rejects.toBeInstanceOf(ToolError)
  })
})

describe('agregar a Claude desde la app', () => {
  it('arma el link de claude.ai y el comando de Claude Code con la dirección del conector', async () => {
    const { claudeInstallLink, claudeCodeCommand } = await import('../src/components/ClaudeSettings')
    const url = 'https://meal-plan-tracker.salaesp.workers.dev/api/mcp'
    const link = new URL(claudeInstallLink(url))
    expect(link.origin + link.pathname).toBe('https://claude.ai/customize/connectors')
    expect(link.searchParams.get('modal')).toBe('add-custom-connector')
    expect(link.searchParams.get('connectorName')).toBe('meal-tracker')
    expect(link.searchParams.get('connectorUrl')).toBe(url)
    expect(claudeCodeCommand(url)).toBe(`claude mcp add --transport http --scope user meal-tracker ${url}`)
  })
})
