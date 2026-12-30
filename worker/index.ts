/**
 * Worker de la app. Cloudflare sirve los archivos estáticos y solo `/api/*`
 * pasa por acá (`run_worker_first` en wrangler.jsonc).
 *
 * Todo `/api/*` exige sesión, salvo `/api/auth/*` y el conector MCP
 * (`/api/mcp` y `/api/oauth/*`, que tienen su propio OAuth). Las rutas nuevas van
 * en `routes` y quedan protegidas por defecto.
 */
import { ConfigError, createAuth, jsonError, type AuthEnv } from './auth'
import { handleGetData, handlePutData } from './data'
import { handleMcp, type McpEnv } from './mcp'
import { handleAuthorize, handleConnections, handleRegister, handleToken, handleWellKnown, MCP_PATH } from './oauth'
import { handleParsePlan, type ParseEnv } from './parse-plan'
import { handleMark, handlePushKey, handleSubscribe, handleTest, handleUnsubscribe, runReminders, type PushEnv } from './push'

export interface Env extends AuthEnv, PushEnv, McpEnv, ParseEnv {
  ASSETS?: { fetch(request: Request): Promise<Response> }
}

type Route = (request: Request, env: Env, userId: string) => Promise<Response>

const routes: Record<string, Partial<Record<string, Route>>> = {
  '/api/parse-plan': { POST: (request, env) => handleParsePlan(request, env) },
  '/api/data': {
    GET: (_request, env, userId) => handleGetData(env.DB, userId),
    PUT: (request, env, userId) => handlePutData(request, env.DB, userId),
  },
  '/api/push/key': { GET: async (_request, env) => handlePushKey(env) },
  '/api/push/subscription': { PUT: handleSubscribe, DELETE: handleUnsubscribe },
  '/api/push/mark': { POST: handleMark },
  '/api/push/test': { POST: (request, env, userId) => handleTest(request, env, userId) },
  '/api/mcp/connections': {
    GET: (request, env, userId) => handleConnections(request, env.DB, userId),
    DELETE: (request, env, userId) => handleConnections(request, env.DB, userId),
  },
}

async function handleApi(request: Request, env: Env, path: string): Promise<Response> {
  // Conector MCP: se entra con su propio token, no con la sesión.
  if (path === MCP_PATH) return handleMcp(request, env)
  if (path === '/api/oauth/register' || path === '/api/oauth/token') {
    if (!env.DB) return jsonError(500, 'Falta la base de datos.')
    return path === '/api/oauth/register' ? handleRegister(request, env.DB) : handleToken(request, env.DB)
  }
  try {
    if (path === '/api/oauth/authorize') {
      if (!env.DB) return jsonError(500, 'Falta la base de datos.')
      return await handleAuthorize(request, { ...env, DB: env.DB })
    }
    const auth = createAuth(env)
    // Ingreso con Google, callback, sesión y salida.
    if (path.startsWith('/api/auth/')) return await auth.handler(request)

    const session = await auth.api.getSession({ headers: request.headers })
    if (!session) return jsonError(401, 'Tenés que iniciar sesión.')

    const methods = Object.hasOwn(routes, path) ? routes[path] : undefined
    if (!methods) return jsonError(404, 'No existe.')
    const route = Object.hasOwn(methods, request.method) ? methods[request.method] : undefined
    if (!route) return jsonError(405, 'Método no permitido.')
    return await route(request, env, session.user.id)
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error
    console.error('auth', error.message)
    return jsonError(500, 'El ingreso no está configurado.')
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname
    if (path.startsWith('/api/')) return handleApi(request, env, path)
    if (path.startsWith('/.well-known/')) return handleWellKnown(request, path) ?? jsonError(404, 'No existe.')
    return env.ASSETS ? env.ASSETS.fetch(request) : jsonError(404, 'No existe.')
  },

  /** Recordatorios, cada 30 minutos (`triggers` en wrangler.jsonc). */
  async scheduled(_controller: unknown, env: Env, ctx: { waitUntil(promise: Promise<unknown>): void }): Promise<void> {
    ctx.waitUntil(runReminders(env))
  },
}
