import { readdirSync, readFileSync } from 'node:fs'
import { betterAuth } from 'better-auth'
import { getMigrations } from 'better-auth/db/migration'
import { testUtils } from 'better-auth/plugins'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { getPlatformProxy } from 'wrangler'
import { authOptions, type D1 } from '../worker/auth'
import worker, { type Env } from '../worker/index'
import { handleTest, runReminders } from '../worker/push'
import { readCachedUser, resolveAuth } from '../src/auth/state'
import { addSupplement, supplementsFor, toggleTrained } from '../src/domain/tracking'
import { initialData, parseData } from '../src/store/storage'

const ORIGIN = 'http://localhost:5173'

let proxy: Awaited<ReturnType<typeof getPlatformProxy<{ DB: D1 }>>>
let env: Env

beforeAll(async () => {
  // D1 local en memoria, sin tocar la cuenta de Cloudflare.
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

const callApi = (path: string, headers?: Headers, environment: Env = env, method = 'POST') =>
  worker.fetch(new Request(`${ORIGIN}${path}`, { method, headers }), environment)

const authRoute = ({ request }: { request: Request }) => worker.fetch(request, env)

describe('base de datos', () => {
  it('las migraciones cubren lo que pide la configuración de auth', async () => {
    const pending = await getMigrations(authOptions(env))
    expect(pending.toBeCreated).toEqual([])
    expect(pending.toBeAdded).toEqual([])
  })
})

describe('protección de /api', () => {
  it('rechaza sin sesión', async () => {
    expect((await callApi('/api/parse-plan')).status).toBe(401)
    expect((await callApi('/api/ruta-que-no-existe')).status).toBe(401)
  })

  it('rechaza una cookie falsificada', async () => {
    const headers = new Headers({ cookie: 'better-auth.session_token=inventado.firma' })
    expect((await callApi('/api/parse-plan', headers)).status).toBe(401)
  })

  it('con sesión válida llega a la ruta', async () => {
    const { headers } = await login('una@example.com')
    // Sin binding de IA la ruta responde su propio error: pasó el control de sesión.
    const response = await callApi('/api/parse-plan', headers)
    expect(await response.json()).toEqual({ error: 'Falta el binding de Workers AI.' })
  })

  it('con sesión distingue ruta y método inexistentes', async () => {
    const { headers } = await login('dos@example.com')
    expect((await callApi('/api/nada', headers)).status).toBe(404)
    expect((await callApi('/api/constructor', headers)).status).toBe(404)
    expect((await callApi('/api/parse-plan', headers, env, 'GET')).status).toBe(405)
  })

  it('cada sesión es de su dueño', async () => {
    const first = await login('tres@example.com')
    const second = await login('cuatro@example.com')
    for (const { user, headers } of [first, second]) {
      const response = await callApi('/api/auth/get-session', headers, env, 'GET')
      expect(((await response.json()) as { user: { id: string } }).user.id).toBe(user.id)
    }
  })

  it('falla cerrado si falta configuración', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    expect((await callApi('/api/parse-plan', undefined, { DB: env.DB })).status).toBe(500)
  })

  it('lo que no es /api lo sirven los archivos estáticos', async () => {
    const assets = { fetch: vi.fn(async () => new Response('index')) }
    const response = await callApi('/semana', undefined, { ASSETS: assets }, 'GET')
    expect(await response.text()).toBe('index')
  })
})

describe('registro en la base', () => {
  const put = (headers: Headers, body: string, query = '') =>
    worker.fetch(
      new Request(`${ORIGIN}/api/data${query}`, { method: 'PUT', headers: new Headers([...headers, ['content-type', 'application/json']]), body }),
      env,
    )

  it('guarda y devuelve el registro de cada persona, sin mezclarlos', async () => {
    const first = await login('datos1@example.com')
    const second = await login('datos2@example.com')
    expect(((await (await callApi('/api/data', first.headers, env, 'GET')).json()) as { data: unknown }).data).toBeNull()

    const saved = JSON.stringify({ ...initialData(), updatedAt: 5 })
    expect((await put(first.headers, saved)).status).toBe(200)
    const read = (await (await callApi('/api/data', first.headers, env, 'GET')).json()) as { data: string }
    expect(parseData(read.data)?.updatedAt).toBe(5)
    const other = (await (await callApi('/api/data', second.headers, env, 'GET')).json()) as { data: unknown }
    expect(other.data).toBeNull()
  })

  it('una subida no pisa lo que otro dispositivo guardó antes; ?replace=1 sí', async () => {
    const { headers } = await login('datos4@example.com')
    const read = async () =>
      parseData(((await (await callApi('/api/data', headers, env, 'GET')).json()) as { data: string }).data)!
    const phone = addSupplement(initialData(), '2026-11-26', 'c', 'Creatina')
    const computer = toggleTrained(initialData(), '2026-11-26')
    await put(headers, JSON.stringify(phone))
    await put(headers, JSON.stringify(computer))
    const merged = await read()
    expect(supplementsFor(merged, '2026-11-26').map((entry) => entry.name)).toEqual(['Creatina'])
    expect(merged.days['2026-11-26']?.trained).toBe(true)

    await put(headers, JSON.stringify(initialData()), '?replace=1')
    expect(supplementsFor(await read(), '2026-11-26')).toEqual([])
  })

  it('rechaza datos inválidos y pedidos sin sesión', async () => {
    const { headers } = await login('datos3@example.com')
    expect((await put(headers, '{"roto"')).status).toBe(400)
    expect((await callApi('/api/data', undefined, env, 'GET')).status).toBe(401)
  })
})

describe('ingreso con Google', () => {
  it('redirige a Google con el callback de la app', async () => {
    const request = new Request(`${ORIGIN}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
    })
    const response = await authRoute({ request })
    expect(response.status).toBe(200)
    const { url } = (await response.json()) as { url: string }
    const target = new URL(url)
    expect(target.host).toBe('accounts.google.com')
    expect(target.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/auth/callback/google`)
  })

  it('no permite volver a un sitio ajeno después de ingresar', async () => {
    const request = new Request(`${ORIGIN}/api/auth/sign-in/social`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify({ provider: 'google', callbackURL: 'https://sitio-ajeno.test/' }),
    })
    expect((await authRoute({ request })).status).toBe(403)
  })
})

describe('estado de sesión en la app', () => {
  const user = { id: '1', name: 'A', email: 'a@example.com' }

  it('abre sin conexión con el último usuario conocido', () => {
    expect(resolveAuth({ isPending: false, user: null, error: {} }, user)).toEqual({
      status: 'signed-in',
      user,
      offline: true,
    })
    expect(resolveAuth({ isPending: false, user: null, error: { status: 500 } }, null)).toEqual({
      status: 'signed-out',
      unavailable: true,
    })
  })

  it('sale si el servidor dice que no hay sesión', () => {
    expect(resolveAuth({ isPending: false, user: null, error: null }, user)).toEqual({
      status: 'signed-out',
      unavailable: false,
    })
    expect(resolveAuth({ isPending: false, user: null, error: { status: 401 } }, user).status).toBe('signed-out')
  })

  it('mientras verifica no muestra el ingreso a quien ya había entrado', () => {
    expect(resolveAuth({ isPending: true, user: null, error: null }, user).status).toBe('signed-in')
    expect(resolveAuth({ isPending: true, user: null, error: null }, null).status).toBe('loading')
  })

  it('ignora un usuario guardado ilegible', () => {
    expect(readCachedUser({ getItem: () => '{roto' })).toBeNull()
    expect(readCachedUser({ getItem: () => '{"id":1}' })).toBeNull()
  })

  it('recuerda la foto de perfil si la hay', () => {
    const base = { id: 'u1', name: 'Ana', email: 'ana@example.com' }
    expect(readCachedUser({ getItem: () => JSON.stringify({ ...base, image: 'https://x/a.png' }) })).toEqual({
      ...base,
      image: 'https://x/a.png',
    })
    expect(readCachedUser({ getItem: () => JSON.stringify({ ...base, image: 3 }) })).toEqual(base)
  })
})

describe('recordatorios', () => {
  const send = (path: string, headers: Headers, method: string, body: unknown, environment: Env = env) =>
    worker.fetch(
      new Request(`${ORIGIN}${path}`, {
        method,
        headers: new Headers([...headers, ['content-type', 'application/json']]),
        body: JSON.stringify(body),
      }),
      environment,
    )

  // Claves de ejemplo de RFC 8291: el cifrado funciona aunque nadie las reciba.
  const subscription = (endpoint: string) => ({
    endpoint,
    keys: {
      p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
      auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    },
  })
  const prefs = { mode: 'minimo', dayEnd: '22:30', timeZone: 'America/Argentina/Buenos_Aires' }

  async function withVapid(): Promise<Env> {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])) as CryptoKeyPair
    const raw = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)
    const publicKey = btoa(String.fromCharCode(...raw)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
    const privateKey = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d!
    return { ...env, VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey, VAPID_SUBJECT: 'mailto:test@example.com' }
  }

  async function seed(headers: Headers) {
    const data = initialData(undefined, '2026-03-02', { mealTimes: {}, onboardedAt: '2026-03-02' })
    await send('/api/data', headers, 'PUT', data)
  }

  it('sin claves VAPID avisa que no está configurado', async () => {
    const { headers } = await login('push0@example.com')
    expect((await callApi('/api/push/key', headers, env, 'GET')).status).toBe(503)
  })

  it('rechaza suscripciones a servicios desconocidos o con datos inválidos', async () => {
    const { headers } = await login('push1@example.com')
    const bad = await send('/api/push/subscription', headers, 'PUT', { subscription: subscription('https://evil.example/x'), ...prefs })
    expect(bad.status).toBe(400)
    const badMode = await send('/api/push/subscription', headers, 'PUT', {
      subscription: subscription('https://fcm.googleapis.com/fcm/send/a1'),
      ...prefs,
      mode: 'siempre',
    })
    expect(badMode.status).toBe(400)
  })

  it('manda el cierre del día una sola vez y borra suscripciones vencidas', async () => {
    const environment = await withVapid()
    const { headers } = await login('push2@example.com')
    await seed(headers)
    const ok = await send('/api/push/subscription', headers, 'PUT', { subscription: subscription('https://fcm.googleapis.com/fcm/send/ok'), ...prefs })
    expect(ok.status).toBe(200)
    await send('/api/push/subscription', headers, 'PUT', { subscription: subscription('https://fcm.googleapis.com/fcm/send/gone'), ...prefs })
    expect((await (await callApi('/api/push/key', headers, environment, 'GET')).json()) as object).toEqual({
      publicKey: environment.VAPID_PUBLIC_KEY,
    })

    const calls: string[] = []
    const fetcher = (async (url: string) => {
      calls.push(url)
      return new Response(null, { status: url.endsWith('/gone') ? 410 : 201 })
    }) as unknown as typeof fetch
    // 22:30 en Buenos Aires.
    const at = Date.UTC(2026, 2, 3, 1, 30)
    const mine = (url: string) => url.endsWith('/ok') || url.endsWith('/gone')
    await runReminders(environment, at, fetcher)
    expect(calls.filter(mine).sort()).toEqual(['https://fcm.googleapis.com/fcm/send/gone', 'https://fcm.googleapis.com/fcm/send/ok'])

    calls.length = 0
    await runReminders(environment, at + 30 * 60_000, fetcher)
    expect(calls.filter(mine)).toEqual([])
    const rows = (await env.DB!.prepare('select endpoint, sent_keys from push_subscription where endpoint like ?').bind('%/ok').all()) as {
      results: { sent_keys: string }[]
    }
    expect(rows.results).toEqual([{ endpoint: 'https://fcm.googleapis.com/fcm/send/ok', sent_keys: 'cierre' }])
    const gone = await env.DB!.prepare('select 1 from push_subscription where endpoint like ?').bind('%/gone').first()
    expect(gone).toBeNull()
  })

  it('marca una comida desde la notificación y no toca la de otra persona', async () => {
    const { headers } = await login('push3@example.com')
    await seed(headers)
    expect((await send('/api/push/mark', headers, 'POST', { date: '2026-03-02', mealId: 'almuerzo', status: 'partial' })).status).toBe(200)
    expect((await send('/api/push/mark', headers, 'POST', { date: '2026-03-02', mealId: 'inventada', status: 'done' })).status).toBe(400)
    expect((await send('/api/push/mark', headers, 'POST', { date: '2026-03-02', mealId: 'cena', status: 'borrar' })).status).toBe(400)
    const read = (await (await callApi('/api/data', headers, env, 'GET')).json()) as { data: string }
    expect(parseData(read.data)?.days['2026-03-02']?.items.almuerzo?.status).toBe('partial')
  })

  it('si falta la migración lo dice en vez de un error genérico', async () => {
    const { headers } = await login('push5@example.com')
    const broken: Env = {
      ...env,
      DB: new Proxy(env.DB!, {
        get: (target, key) =>
          key === 'prepare'
            ? (query: string) => {
                if (query.includes('push_subscription')) throw new Error('D1_ERROR: no such table: push_subscription: SQLITE_ERROR')
                return target.prepare(query)
              }
            : Reflect.get(target, key, target),
      }),
    }
    const response = await send('/api/push/subscription', headers, 'PUT', { subscription: subscription('https://fcm.googleapis.com/fcm/send/m'), ...prefs }, broken)
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({ error: 'Falta aplicar la migración de recordatorios en la base.' })
  })

  it('manda un aviso de prueba y, si el servicio lo rechaza, dice qué respondió', async () => {
    const environment = await withVapid()
    const { user, headers } = await login('push6@example.com')
    const endpoint = 'https://fcm.googleapis.com/fcm/send/test'
    await send('/api/push/subscription', headers, 'PUT', { subscription: subscription(endpoint), ...prefs })
    const test = (status: number, text = '', target = endpoint) =>
      handleTest(
        new Request(`${ORIGIN}/api/push/test`, { method: 'POST', body: JSON.stringify({ endpoint: target }) }),
        environment,
        user.id,
        (async () => new Response(text, { status })) as unknown as typeof fetch,
      )

    expect((await test(201)).status).toBe(200)
    const rejected = await test(403, 'invalid JWT provided')
    expect(rejected.status).toBe(502)
    expect(await rejected.json()).toEqual({ error: 'El servicio de push rechazó el envío (403: invalid JWT provided).' })
    expect((await test(201, '', 'https://fcm.googleapis.com/fcm/send/ajeno')).status).toBe(404)
    expect((await test(410)).status).toBe(410)
    expect(await env.DB!.prepare('select 1 from push_subscription where endpoint = ?').bind(endpoint).first()).toBeNull()
    expect((await callApi('/api/push/test', headers, env)).status).toBe(503)
  })

  it('al apagar se borra la suscripción del dispositivo', async () => {
    const { headers } = await login('push4@example.com')
    const endpoint = 'https://fcm.googleapis.com/fcm/send/off'
    await send('/api/push/subscription', headers, 'PUT', { subscription: subscription(endpoint), ...prefs })
    expect((await send('/api/push/subscription', headers, 'DELETE', { endpoint })).status).toBe(200)
    expect(await env.DB!.prepare('select 1 from push_subscription where endpoint = ?').bind(endpoint).first()).toBeNull()
  })
  it('si el navegador cambia la suscripción, la nueva conserva el horario de la anterior', async () => {
    const { headers } = await login('push7@example.com')
    const before = 'https://fcm.googleapis.com/fcm/send/old'
    const after = 'https://fcm.googleapis.com/fcm/send/new'
    await send('/api/push/subscription', headers, 'PUT', { subscription: subscription(before), ...prefs, dayEnd: '21:00' })
    const moved = await send('/api/push/subscription', headers, 'PUT', { subscription: subscription(after), oldEndpoint: before })
    expect(moved.status).toBe(200)
    const rows = (await env.DB!.prepare('select endpoint, day_end from push_subscription where endpoint like ?').bind('%/old').all()) as {
      results: unknown[]
    }
    expect(rows.results).toEqual([])
    const row = (await env.DB!.prepare('select day_end from push_subscription where endpoint = ?').bind(after).first()) as { day_end: string }
    expect(row.day_end).toBe('21:00')
    // Sin una anterior de la cual tomar los datos, se rechaza.
    expect((await send('/api/push/subscription', headers, 'PUT', { subscription: subscription('https://fcm.googleapis.com/fcm/send/x'), oldEndpoint: 'https://fcm.googleapis.com/nada' })).status).toBe(400)
  })
})
