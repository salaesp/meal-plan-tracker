/**
 * Envío de Web Push con WebCrypto, sin dependencias: firma VAPID (RFC 8292) y
 * cifrado del mensaje `aes128gcm` (RFC 8291).
 */

export interface PushSubscriptionKeys {
  endpoint: string
  /** Clave pública del navegador (base64url, 65 bytes sin comprimir). */
  p256dh: string
  /** Secreto de autenticación (base64url, 16 bytes). */
  auth: string
}

export interface VapidKeys {
  /** Clave pública sin comprimir, base64url. */
  publicKey: string
  /** Clave privada (`d`), base64url. */
  privateKey: string
  /** `mailto:` o URL de contacto que exige el servicio de push. */
  subject: string
}

const encoder = new TextEncoder()

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(value.length / 4) * 4, '=')
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
}

export function toBase64Url(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function concat(...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

async function hmac(key: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const imported = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', imported, data))
}

/** Clave privada P-256 a partir de `d` y la pública sin comprimir. */
function privateJwk(publicKey: Uint8Array, d: string): JsonWebKey {
  return {
    kty: 'EC',
    crv: 'P-256',
    d,
    x: toBase64Url(publicKey.slice(1, 33)),
    y: toBase64Url(publicKey.slice(33, 65)),
    ext: true,
  }
}

/** Para los tests: par de claves y salt fijos en vez de aleatorios. */
export interface EncryptOptions {
  serverKeys?: { publicKey: string; privateKey: string }
  salt?: Uint8Array<ArrayBuffer>
}

/** Cuerpo cifrado `aes128gcm` de un mensaje, en un único registro. */
export async function encryptPayload(
  subscription: Pick<PushSubscriptionKeys, 'p256dh' | 'auth'>,
  payload: Uint8Array<ArrayBuffer>,
  options: EncryptOptions = {},
): Promise<Uint8Array<ArrayBuffer>> {
  const uaPublic = fromBase64Url(subscription.p256dh)
  const authSecret = fromBase64Url(subscription.auth)
  const salt = options.salt ?? crypto.getRandomValues(new Uint8Array(16))

  let asPrivate: CryptoKey
  let asPublic: Uint8Array<ArrayBuffer>
  if (options.serverKeys) {
    asPublic = fromBase64Url(options.serverKeys.publicKey)
    asPrivate = await crypto.subtle.importKey(
      'jwk',
      privateJwk(asPublic, options.serverKeys.privateKey),
      { name: 'ECDH', namedCurve: 'P-256' },
      false,
      ['deriveBits'],
    )
  } else {
    const pair = (await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])) as CryptoKeyPair
    asPrivate = pair.privateKey
    asPublic = new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer)
  }

  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const ecdhSecret = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asPrivate, 256))

  // HKDF en dos pasos, como en la sección 3.4 de RFC 8291.
  const prkKey = await hmac(authSecret, ecdhSecret)
  const keyInfo = concat(encoder.encode('WebPush: info\0'), uaPublic, asPublic, new Uint8Array([1]))
  const ikm = await hmac(prkKey, keyInfo)
  const prk = await hmac(salt, ikm)
  const cek = (await hmac(prk, concat(encoder.encode('Content-Encoding: aes128gcm\0'), new Uint8Array([1])))).slice(0, 16)
  const nonce = (await hmac(prk, concat(encoder.encode('Content-Encoding: nonce\0'), new Uint8Array([1])))).slice(0, 12)

  const aesKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt'])
  // 0x02: delimitador del último (y único) registro, sin relleno.
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, concat(payload, new Uint8Array([2]))),
  )

  const recordSize = new Uint8Array(4)
  new DataView(recordSize.buffer).setUint32(0, 4096)
  return concat(salt, recordSize, new Uint8Array([asPublic.length]), asPublic, ciphertext)
}

/** Encabezado `Authorization` VAPID para el origen del servicio de push. */
export async function vapidAuthorization(endpoint: string, vapid: VapidKeys, now = Date.now()): Promise<string> {
  const header = toBase64Url(encoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })))
  const claims = toBase64Url(
    encoder.encode(
      JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 60 * 60, sub: vapid.subject }),
    ),
  )
  const key = await crypto.subtle.importKey(
    'jwk',
    privateJwk(fromBase64Url(vapid.publicKey), vapid.privateKey),
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign'],
  )
  // WebCrypto devuelve la firma como r || s, que es lo que pide JWS.
  const signature = new Uint8Array(
    await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, encoder.encode(`${header}.${claims}`)),
  )
  return `vapid t=${header}.${claims}.${toBase64Url(signature)}, k=${vapid.publicKey}`
}

export type PushResult = 'sent' | 'gone' | 'failed'

export interface PushOutcome {
  result: PushResult
  /** Código HTTP del servicio de push. */
  status: number
  /** Lo que respondió el servicio cuando no aceptó el envío (recortado), para diagnosticar. */
  detail?: string
}

/** Manda un mensaje y devuelve qué respondió el servicio de push. */
export async function deliverPush(
  subscription: PushSubscriptionKeys,
  message: unknown,
  vapid: VapidKeys,
  fetcher: typeof fetch = fetch,
): Promise<PushOutcome> {
  const body = await encryptPayload(subscription, encoder.encode(JSON.stringify(message)))
  const response = await fetcher(subscription.endpoint, {
    method: 'POST',
    headers: {
      authorization: await vapidAuthorization(subscription.endpoint, vapid),
      'content-encoding': 'aes128gcm',
      'content-type': 'application/octet-stream',
      // Un recordatorio viejo ya no sirve: si el teléfono no lo recibe en 1 h, se descarta.
      ttl: '3600',
      // Con `normal`, Android en reposo (de noche, el teléfono quieto) lo demora
      // hasta su próxima ventana y puede vencer la hora antes de mostrarse.
      urgency: 'high',
    },
    body,
  })
  if (response.ok) return { result: 'sent', status: response.status }
  const detail = (await response.text().catch(() => '')).trim().slice(0, 300) || undefined
  const result = response.status === 404 || response.status === 410 ? 'gone' : 'failed'
  return { result, status: response.status, ...(detail ? { detail } : {}) }
}

/**
 * Manda un mensaje. `gone`: la suscripción ya no existe (404/410) y hay que
 * borrarla.
 */
export async function sendPush(
  subscription: PushSubscriptionKeys,
  message: unknown,
  vapid: VapidKeys,
  fetcher: typeof fetch = fetch,
): Promise<PushResult> {
  return (await deliverPush(subscription, message, vapid, fetcher)).result
}

/** Servicios de push de los navegadores. Evita que la API mande pedidos a cualquier URL. */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /(^|\.)push\.apple\.com$/,
  /(^|\.)notify\.windows\.com$/,
]

export function isPushEndpoint(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1000) return false
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && PUSH_HOSTS.some((host) => host.test(url.hostname))
  } catch {
    return false
  }
}
