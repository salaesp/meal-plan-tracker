/**
 * OAuth 2.1 para el conector MCP (Claude): una fachada chica sobre el login de
 * Google que ya tiene la app, sin librerías nuevas. Un cliente MCP sin token
 * recibe 401 con la dirección de la metadata, se registra solo, manda a la
 * persona a /api/oauth/authorize (entra con Google y confirma) y canjea el
 * código por un token.
 *
 * - Discovery: `/.well-known/oauth-protected-resource` (RFC 9728) y
 *   `/.well-known/oauth-authorization-server` (RFC 8414).
 * - Registro dinámico: `POST /api/oauth/register` (RFC 7591).
 * - Autorización: `GET/POST /api/oauth/authorize`, PKCE S256 obligatorio. Cada
 *   conexión pasa por el ingreso con Google (elegir la cuenta) antes de confirmar.
 * - Token: `POST /api/oauth/token` (`authorization_code` y `refresh_token`).
 *
 * Los tokens son opacos y en la base queda solo su SHA-256. Cada conexión es una
 * fila de `mcp_connection`; borrarla (Ajustes → Claude) corta el acceso y la
 * renovación.
 */
import { createAuth, jsonError, type AuthEnv, type D1 } from './auth'

type Auth = ReturnType<typeof createAuth>

export const MCP_PATH = '/api/mcp'
export const SCOPE = 'mcp'
export const AUTH_METHODS = ['none', 'client_secret_post', 'client_secret_basic']
export const GRANT_TYPES = ['authorization_code', 'refresh_token']

/** Vida del código de autorización. */
const CODE_TTL_MS = 5 * 60 * 1000
/** Para conectar, el ingreso con Google tiene que ser así de reciente; si no, se vuelve a pedir. */
const FRESH_LOGIN_MS = 10 * 60 * 1000
/** Parámetros que agrega la vuelta de Google y no son del pedido del cliente. */
const LOGIN_PARAMS = ['ingreso', 'error', 'error_description', 'decision']
/** Conexiones como máximo por persona (cada alta de conector suma una). */
const MAX_CONNECTIONS = 20

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version',
}
const noStore = { 'cache-control': 'no-store' }

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { ...CORS, ...noStore, ...headers } })

const oauthError = (error: string, description: string, status = 400) =>
  json({ error, error_description: description }, status)

/* ---------- Utilidades ---------- */

function base64url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export const randomToken = (prefix: string, bytes = 32) => prefix + base64url(crypto.getRandomValues(new Uint8Array(bytes)))

async function sha256(text: string): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)))
}

export async function hashToken(token: string): Promise<string> {
  return [...(await sha256(token))].map((byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** Comparación sin cortar antes, para no filtrar cuántos caracteres coinciden. */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let index = 0; index < a.length; index += 1) diff |= a.charCodeAt(index) ^ b.charCodeAt(index)
  return diff === 0
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!)

/** Solo https, o http a la propia máquina (clientes de escritorio y desarrollo). */
function isRedirectUri(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 2048) return false
  try {
    const url = new URL(value)
    if (url.hash) return false
    if (url.protocol === 'https:') return true
    return url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  } catch {
    return false
  }
}

/* ---------- Discovery ---------- */

/** Documentos `/.well-known/*`. Algunos clientes los piden con el path del recurso al final. */
export function handleWellKnown(request: Request, path: string): Response | null {
  const origin = new URL(request.url).origin
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (path === '/.well-known/oauth-protected-resource' || path === `/.well-known/oauth-protected-resource${MCP_PATH}`) {
    return json({
      resource: `${origin}${MCP_PATH}`,
      authorization_servers: [origin],
      scopes_supported: [SCOPE],
      bearer_methods_supported: ['header'],
      resource_name: 'Mi plan de comidas',
    })
  }
  const asPaths = [
    '/.well-known/oauth-authorization-server',
    `/.well-known/oauth-authorization-server${MCP_PATH}`,
    '/.well-known/openid-configuration',
    `/.well-known/openid-configuration${MCP_PATH}`,
  ]
  if (asPaths.includes(path)) {
    return json({
      issuer: origin,
      authorization_endpoint: `${origin}/api/oauth/authorize`,
      token_endpoint: `${origin}/api/oauth/token`,
      registration_endpoint: `${origin}/api/oauth/register`,
      response_types_supported: ['code'],
      grant_types_supported: GRANT_TYPES,
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: AUTH_METHODS,
      scopes_supported: [SCOPE],
    })
  }
  return null
}

/** 401 que dispara el flujo OAuth en el cliente MCP. */
export function unauthorized(request: Request): Response {
  const origin = new URL(request.url).origin
  return json({ error: 'Falta conectar la cuenta.' }, 401, {
    'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource", scope="${SCOPE}"`,
    'access-control-expose-headers': 'www-authenticate',
  })
}

/* ---------- Registro ---------- */

/** POST /api/oauth/register — acepta cualquier cliente y respeta lo que pide (ChatGPT rechaza si no). */
export async function handleRegister(request: Request, db: D1): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (request.method !== 'POST') return oauthError('invalid_request', 'Usar POST.', 405)
  const text = await request.text()
  if (text.length > 16_000) return oauthError('invalid_client_metadata', 'Pedido demasiado grande.')
  let body: Record<string, unknown>
  try {
    const value: unknown = text ? JSON.parse(text) : {}
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error()
    body = value as Record<string, unknown>
  } catch {
    return oauthError('invalid_client_metadata', 'JSON inválido.')
  }
  const redirectUris = Array.isArray(body.redirect_uris) ? body.redirect_uris : []
  if (!redirectUris.length || redirectUris.length > 10 || !redirectUris.every(isRedirectUri)) {
    return oauthError('invalid_redirect_uri', 'redirect_uris: entre 1 y 10, https (o http a localhost).')
  }
  const authMethod = body.token_endpoint_auth_method ?? 'none'
  if (typeof authMethod !== 'string' || !AUTH_METHODS.includes(authMethod)) {
    return oauthError('invalid_client_metadata', `token_endpoint_auth_method: ${AUTH_METHODS.join(', ')}.`)
  }
  const grantTypes = Array.isArray(body.grant_types) ? body.grant_types : ['authorization_code']
  if (!grantTypes.length || grantTypes.some((grant) => !GRANT_TYPES.includes(grant as string))) {
    return oauthError('invalid_client_metadata', `grant_types: ${GRANT_TYPES.join(', ')}.`)
  }
  const clientId = randomToken('mpc_', 16)
  const secret = authMethod === 'none' ? '' : randomToken('mps_', 24)
  const clientName = typeof body.client_name === 'string' ? body.client_name.trim().slice(0, 100) : ''
  await db
    .prepare('insert into oauth_client (client_id, redirect_uris, client_name, secret_hash, created_at) values (?, ?, ?, ?, ?)')
    .bind(clientId, JSON.stringify(redirectUris), clientName, secret ? await hashToken(secret) : '', Date.now())
    .run()
  return json(
    {
      client_id: clientId,
      client_id_issued_at: Math.floor(Date.now() / 1000),
      ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
      redirect_uris: redirectUris,
      token_endpoint_auth_method: authMethod,
      grant_types: grantTypes,
      response_types: ['code'],
      ...(typeof body.scope === 'string' ? { scope: body.scope } : {}),
      ...(clientName ? { client_name: clientName } : {}),
    },
    201,
  )
}

/* ---------- Autorización ---------- */

interface ClientRow {
  client_id: string
  redirect_uris: string
  client_name: string
  secret_hash: string
}

interface AuthorizeParams {
  clientId: string
  redirectUri: string
  codeChallenge: string
  state: string | null
}

const page = (title: string, body: string, status = 200, head = '') =>
  new Response(
    `<!doctype html><html lang="es"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<meta name="robots" content="noindex">${head}<title>${escapeHtml(title)}</title><style>` +
      `body{font-family:system-ui,sans-serif;max-width:26rem;margin:12vh auto;padding:0 1.25rem;line-height:1.5;color:#1f2a1f}` +
      `h1{font-size:1.35rem}p{color:#4a554a}.host{font-weight:600;color:#1f2a1f}a{color:#2f6b3a}` +
      `button{font:inherit;padding:.7rem 1.2rem;border-radius:999px;border:0;cursor:pointer}` +
      `.primary{background:#2f6b3a;color:#fff}.ghost{background:#e7ece5;color:#1f2a1f;margin-left:.5rem}` +
      `@media (prefers-color-scheme:dark){body{background:#151a15;color:#e6ece4}p{color:#aab5a8}.host{color:#e6ece4}.ghost{background:#2a322a;color:#e6ece4}}` +
      `</style></head><body>${body}</body></html>`,
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        // Que nadie la meta en un iframe para hacerle tocar "Conectar".
        'x-frame-options': 'DENY',
        'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'`,
        ...noStore,
      },
    },
  )

/**
 * Respuesta al POST de la confirmación: una página que sigue sola, no un 302. Chrome aplica
 * form-action a cada salto de las redirecciones que siguen a un formulario, y la vuelta de
 * Gemini (oauth-redirect.googleusercontent.com) redirige otra vez a otro origen de Google:
 * con un 302 ese segundo salto quedaba bloqueado y Gemini nunca recibía el código. Un meta
 * refresh es una navegación nueva, fuera de form-action.
 */
function continueTo(target: URL): Response {
  const href = escapeHtml(target.toString())
  return page(
    'Volviendo…',
    `<h1>Listo</h1><p>Volviendo a <span class="host">${escapeHtml(target.host)}</span>… ` +
      `Si no pasa nada, <a href="${href}">tocá acá</a>.</p>`,
    200,
    `<meta http-equiv="refresh" content="0;url=${href}"><meta name="referrer" content="no-referrer">`,
  )
}

const badRequest = (message: string) => page('No se pudo conectar', `<h1>No se pudo conectar</h1><p>${escapeHtml(message)}</p>`, 400)

/** Valida el pedido contra lo registrado. Devuelve los datos o la página de error. */
async function readAuthorize(db: D1, params: URLSearchParams): Promise<{ params: AuthorizeParams; client: ClientRow } | Response> {
  const clientId = params.get('client_id') ?? ''
  const redirectUri = params.get('redirect_uri') ?? ''
  const codeChallenge = params.get('code_challenge') ?? ''
  if (params.get('response_type') !== 'code') return badRequest('response_type tiene que ser "code".')
  if (!clientId || !redirectUri) return badRequest('Faltan client_id o redirect_uri.')
  if (!/^[A-Za-z0-9_-]{43}$/.test(codeChallenge) || params.get('code_challenge_method') !== 'S256') {
    return badRequest('Se requiere PKCE con code_challenge_method=S256.')
  }
  const client = (await db.prepare('select * from oauth_client where client_id = ?').bind(clientId).first()) as ClientRow | null
  if (!client) return badRequest('Cliente desconocido. Volvé a agregar el conector.')
  let uris: unknown
  try {
    uris = JSON.parse(client.redirect_uris)
  } catch {
    uris = []
  }
  if (!Array.isArray(uris) || !uris.some((uri) => typeof uri === 'string' && safeEqual(uri, redirectUri))) {
    return badRequest('La dirección de vuelta no está registrada para este cliente.')
  }
  return { params: { clientId, redirectUri, codeChallenge, state: params.get('state') }, client }
}

/** El mismo pedido de autorización, sin lo que agregó la vuelta de Google. */
function authorizePath(url: URL, params: URLSearchParams): string {
  const query = new URLSearchParams(params)
  for (const key of LOGIN_PARAMS) query.delete(key)
  return `${url.pathname}?${query.toString()}`
}

/**
 * Manda a elegir la cuenta en Google y, al volver, retoma este mismo pedido. Better Auth
 * arma la dirección de Google y deja su cookie de estado, que viaja en esta redirección.
 */
async function signInWithGoogle(auth: Auth, request: Request, back: string): Promise<Response> {
  let target: unknown
  let cookies: string[] = []
  try {
    const started = await auth.api.signInSocial({
      body: { provider: 'google', callbackURL: back, errorCallbackURL: `${back}&ingreso=error` },
      headers: request.headers,
      asResponse: true,
    })
    if (started.ok) {
      target = ((await started.json()) as { url?: unknown }).url
      cookies = started.headers.getSetCookie()
    }
  } catch (error) {
    console.error('oauth: ingreso con Google', error)
  }
  if (typeof target !== 'string' || !target.startsWith('https://')) {
    return page('No se pudo conectar', '<h1>No se pudo conectar</h1><p>El ingreso con Google no está disponible.</p>', 500)
  }
  const headers = new Headers({ location: target, ...noStore })
  for (const cookie of cookies) headers.append('set-cookie', cookie)
  return new Response(null, { status: 302, headers })
}

/**
 * GET manda a entrar con Google (si el ingreso no es reciente) y después muestra la
 * confirmación; POST, desde esa misma página, emite el código y vuelve al cliente.
 */
export async function handleAuthorize(request: Request, env: AuthEnv & { DB: D1 }): Promise<Response> {
  const url = new URL(request.url)
  if (request.method !== 'GET' && request.method !== 'POST') return jsonError(405, 'Método no permitido.')
  const isPost = request.method === 'POST'
  if (isPost) {
    // Solo desde la página de confirmación de esta misma app.
    const origin = request.headers.get('origin')
    if (origin !== url.origin) return jsonError(403, 'Origen no permitido.')
  }
  const params = isPost ? new URLSearchParams(await request.text()) : url.searchParams
  const checked = await readAuthorize(env.DB, params)
  if (checked instanceof Response) return checked
  const back = authorizePath(url, params)

  if (!isPost && params.get('ingreso') === 'error') {
    // Google no completó el ingreso (cancelado o con error): sin reintento automático, para no hacer un bucle.
    const cancel = new URL(checked.params.redirectUri)
    cancel.searchParams.set('error', 'access_denied')
    if (checked.params.state !== null) cancel.searchParams.set('state', checked.params.state)
    return page(
      'No se pudo conectar',
      `<h1>No se completó el ingreso con Google</h1><p>Para conectar hay que entrar con tu cuenta de Google.</p>` +
        `<p><a href="${escapeHtml(back)}">Probar de nuevo</a> · <a href="${escapeHtml(cancel.toString())}">Cancelar</a></p>`,
    )
  }

  const auth = createAuth(env)
  const session = await auth.api.getSession({ headers: request.headers })
  if (!session) {
    // Venció la sesión entre la confirmación y el envío: se vuelve a empezar por Google.
    if (isPost) return continueTo(new URL(back, url.origin))
    return signInWithGoogle(auth, request, back)
  }
  // Aunque la app ya tenga sesión, cada conexión elige la cuenta en Google.
  const loggedInAt = new Date(session.session.createdAt).getTime()
  if (!isPost && !(Date.now() - loggedInAt < FRESH_LOGIN_MS)) return signInWithGoogle(auth, request, back)

  const { clientId, redirectUri, codeChallenge, state } = checked.params
  const destination = new URL(redirectUri)
  if (!isPost) {
    const name = checked.client.client_name || 'Un cliente MCP'
    const hidden = [...new URLSearchParams(back.slice(back.indexOf('?') + 1)).entries()]
      .map(([key, value]) => `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(value)}">`)
      .join('')
    return page(
      'Conectar',
      `<h1>¿Conectar ${escapeHtml(name)}?</h1>` +
        `<p>Va a poder ver y cargar tus comidas, agua, suplementos y entrenamientos en Mi plan de comidas, ` +
        `como ${escapeHtml(session.user.email)}.</p>` +
        `<p>Vuelve a <span class="host">${escapeHtml(destination.host)}</span>. Lo podés desconectar en Ajustes → Claude.</p>` +
        `<form method="post">${hidden}<button class="primary" name="decision" value="allow">Conectar</button>` +
        `<button class="ghost" name="decision" value="deny">Cancelar</button></form>`,
    )
  }

  if (params.get('decision') !== 'allow') {
    destination.searchParams.set('error', 'access_denied')
    if (state !== null) destination.searchParams.set('state', state)
    return continueTo(destination)
  }
  const code = randomToken('', 24)
  const now = Date.now()
  await env.DB.batch([
    env.DB.prepare('delete from oauth_code where expires_at < ?').bind(now),
    env.DB.prepare(
      'insert into oauth_code (code_hash, client_id, user_id, redirect_uri, code_challenge, expires_at) values (?, ?, ?, ?, ?, ?)',
    ).bind(await hashToken(code), clientId, session.user.id, redirectUri, codeChallenge, now + CODE_TTL_MS),
  ])
  destination.searchParams.set('code', code)
  if (state !== null) destination.searchParams.set('state', state)
  return continueTo(destination)
}

/* ---------- Token ---------- */

const tokenResponse = (accessToken: string, refreshToken: string) =>
  json({ access_token: accessToken, token_type: 'Bearer', refresh_token: refreshToken, scope: SCOPE })

/** POST /api/oauth/token — canje del código (con PKCE) y renovación. */
export async function handleToken(request: Request, db: D1): Promise<Response> {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS })
  if (request.method !== 'POST') return oauthError('invalid_request', 'Usar POST.', 405)
  const text = await request.text()
  if (text.length > 8000) return oauthError('invalid_request', 'Pedido demasiado grande.')
  const form = new URLSearchParams(text)

  // Cliente: secreto en el form (client_secret_post), en Basic, o público.
  let clientId = form.get('client_id')
  let secret = form.get('client_secret')
  const basic = /^Basic\s+(\S+)$/i.exec(request.headers.get('authorization') ?? '')
  if (basic) {
    let decoded = ''
    try {
      decoded = atob(basic[1]!)
    } catch {
      return oauthError('invalid_client', 'Authorization inválido.', 401)
    }
    const colon = decoded.indexOf(':')
    if (colon < 0) return oauthError('invalid_client', 'Authorization inválido.', 401)
    const decode = (value: string) => {
      try {
        return decodeURIComponent(value.replace(/\+/g, ' '))
      } catch {
        return value
      }
    }
    clientId = decode(decoded.slice(0, colon))
    secret = decode(decoded.slice(colon + 1))
  }
  if (!clientId) return oauthError('invalid_request', 'Falta client_id.')
  const client = (await db.prepare('select secret_hash from oauth_client where client_id = ?').bind(clientId).first()) as
    | { secret_hash: string }
    | null
  if (!client) return oauthError('invalid_client', 'Cliente desconocido.', 401)
  if (client.secret_hash && !(secret && safeEqual(await hashToken(secret), client.secret_hash))) {
    return oauthError('invalid_client', 'client_secret inválido.', 401)
  }

  const grant = form.get('grant_type')
  if (grant === 'refresh_token') return refresh(db, clientId, form.get('refresh_token'))
  if (grant !== 'authorization_code') return oauthError('unsupported_grant_type', 'authorization_code o refresh_token.')

  const code = form.get('code')
  const redirectUri = form.get('redirect_uri')
  const verifier = form.get('code_verifier')
  if (!code || !redirectUri || !verifier) return oauthError('invalid_request', 'Faltan code, redirect_uri o code_verifier.')
  // Un solo uso: se borra al leerlo.
  const row = (await db
    .prepare('delete from oauth_code where code_hash = ? returning client_id, user_id, redirect_uri, code_challenge, expires_at')
    .bind(await hashToken(code))
    .first()) as { client_id: string; user_id: string; redirect_uri: string; code_challenge: string; expires_at: number } | null
  if (!row) return oauthError('invalid_grant', 'Código inválido o ya usado.')
  if (row.expires_at < Date.now()) return oauthError('invalid_grant', 'El código venció.')
  if (!safeEqual(row.client_id, clientId)) return oauthError('invalid_grant', 'El código es de otro cliente.')
  if (!safeEqual(row.redirect_uri, redirectUri)) return oauthError('invalid_grant', 'redirect_uri no coincide.')
  if (!safeEqual(base64url(await sha256(verifier)), row.code_challenge)) return oauthError('invalid_grant', 'PKCE no coincide.')

  const count = (await db.prepare('select count(*) as total from mcp_connection where user_id = ?').bind(row.user_id).first()) as {
    total: number
  }
  if (count.total >= MAX_CONNECTIONS) {
    return oauthError('invalid_grant', `Llegaste a ${MAX_CONNECTIONS} conexiones: desconectá alguna en Ajustes → Claude.`)
  }
  const accessToken = randomToken('mpa_')
  const refreshToken = randomToken('mpr_')
  await db
    .prepare(
      'insert into mcp_connection (id, user_id, client_id, access_hash, refresh_hash, created_at, last_used_at) values (?, ?, ?, ?, ?, ?, null)',
    )
    .bind(randomToken('', 12), row.user_id, clientId, await hashToken(accessToken), await hashToken(refreshToken), Date.now())
    .run()
  return tokenResponse(accessToken, refreshToken)
}

/** Rota los dos tokens de la conexión: los anteriores dejan de andar. Desconectada, no hay renovación. */
async function refresh(db: D1, clientId: string, refreshToken: string | null): Promise<Response> {
  if (!refreshToken) return oauthError('invalid_request', 'Falta refresh_token.')
  const accessToken = randomToken('mpa_')
  const nextRefresh = randomToken('mpr_')
  const result = (await db
    .prepare('update mcp_connection set access_hash = ?, refresh_hash = ? where refresh_hash = ? and client_id = ?')
    .bind(await hashToken(accessToken), await hashToken(nextRefresh), await hashToken(refreshToken), clientId)
    .run()) as { meta?: { changes?: number } }
  if (!(result.meta?.changes ?? 0)) return oauthError('invalid_grant', 'refresh_token inválido, ya usado o desconectado.')
  return tokenResponse(accessToken, nextRefresh)
}

/* ---------- Uso del token ---------- */

/** Dueño del token de acceso, o `null`. Anota el último uso. */
export async function userForAccessToken(db: D1, token: string, now = Date.now()): Promise<string | null> {
  if (!/^mpa_[A-Za-z0-9_-]{43}$/.test(token)) return null
  const hash = await hashToken(token)
  const row = (await db
    .prepare('update mcp_connection set last_used_at = ? where access_hash = ? returning user_id')
    .bind(now, hash)
    .first()) as { user_id: string } | null
  return row?.user_id ?? null
}

/* ---------- Ajustes ---------- */

/** GET /api/mcp/connections — conexiones de la persona. DELETE ?id= — desconecta una. */
export async function handleConnections(request: Request, db: D1 | undefined, userId: string): Promise<Response> {
  if (!db) return jsonError(500, 'Falta la base de datos.')
  if (request.method === 'DELETE') {
    const origin = request.headers.get('origin')
    if (origin && origin !== new URL(request.url).origin) return jsonError(403, 'Origen no permitido.')
    const id = new URL(request.url).searchParams.get('id') ?? ''
    await db.prepare('delete from mcp_connection where id = ? and user_id = ?').bind(id, userId).run()
    return Response.json({ ok: true }, { headers: noStore })
  }
  const { results } = (await db
    .prepare(
      'select c.id, o.client_name as name, c.created_at as createdAt, c.last_used_at as lastUsedAt ' +
        'from mcp_connection c join oauth_client o on o.client_id = c.client_id where c.user_id = ? order by c.created_at desc',
    )
    .bind(userId)
    .all()) as { results: { id: string; name: string; createdAt: number; lastUsedAt: number | null }[] }
  return Response.json({ connections: results }, { headers: noStore })
}
