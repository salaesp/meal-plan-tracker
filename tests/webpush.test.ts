import { describe, expect, it } from 'vitest'
import { encryptPayload, fromBase64Url, isPushEndpoint, sendPush, toBase64Url, vapidAuthorization } from '../worker/webpush'

// Ejemplo del apéndice A de RFC 8291.
const RFC = {
  plaintext: 'When I grow up, I want to be a watermelon',
  asPublic: 'BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8',
  asPrivate: 'yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw',
  uaPublic: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
  auth: 'BTBZMqHH6r4Tts7J_aSIgg',
  salt: 'DGv6ra1nlYgDCS1FRnbzlw',
  body:
    'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
}

async function vapidKeys() {
  const pair = (await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as CryptoKeyPair
  const publicKey = toBase64Url(new Uint8Array((await crypto.subtle.exportKey('raw', pair.publicKey)) as ArrayBuffer))
  const privateKey = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d!
  return { publicKey, privateKey, subject: 'mailto:test@example.com', verifyKey: pair.publicKey }
}

describe('web push', () => {
  it('cifra igual que el ejemplo de RFC 8291', async () => {
    const body = await encryptPayload({ p256dh: RFC.uaPublic, auth: RFC.auth }, new TextEncoder().encode(RFC.plaintext), {
      serverKeys: { publicKey: RFC.asPublic, privateKey: RFC.asPrivate },
      salt: fromBase64Url(RFC.salt),
    })
    expect(toBase64Url(body)).toBe(RFC.body)
  })

  it('firma un JWT VAPID verificable para el origen del servicio', async () => {
    const keys = await vapidKeys()
    const header = await vapidAuthorization('https://fcm.googleapis.com/fcm/send/abc', keys, 1_700_000_000_000)
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)
    expect(match).not.toBeNull()
    const [, head, claims, signature, k] = match!
    expect(k).toBe(keys.publicKey)
    expect(JSON.parse(new TextDecoder().decode(fromBase64Url(claims!)))).toEqual({
      aud: 'https://fcm.googleapis.com',
      exp: 1_700_000_000 + 12 * 3600,
      sub: 'mailto:test@example.com',
    })
    const valid = await crypto.subtle.verify(
      { name: 'ECDSA', hash: 'SHA-256' },
      keys.verifyKey,
      fromBase64Url(signature!),
      new TextEncoder().encode(`${head}.${claims}`),
    )
    expect(valid).toBe(true)
  })

  it('informa las suscripciones vencidas', async () => {
    const keys = await vapidKeys()
    const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/abc', p256dh: RFC.uaPublic, auth: RFC.auth }
    const sent: RequestInit[] = []
    const reply = (status: number) => (async (_url: unknown, init?: RequestInit) => {
      sent.push(init!)
      return new Response(null, { status })
    }) as typeof fetch
    expect(await sendPush(subscription, { title: 'Hola' }, keys, reply(201))).toBe('sent')
    expect(await sendPush(subscription, { title: 'Hola' }, keys, reply(410))).toBe('gone')
    expect(await sendPush(subscription, { title: 'Hola' }, keys, reply(500))).toBe('failed')
    expect(new Headers(sent[0]!.headers).get('content-encoding')).toBe('aes128gcm')
    // Si no, Android en reposo lo demora y puede vencer antes de mostrarse.
    expect(new Headers(sent[0]!.headers).get('urgency')).toBe('high')
  })

  it('solo acepta servicios de push conocidos', () => {
    expect(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true)
    expect(isPushEndpoint('https://web.push.apple.com/abc')).toBe(true)
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true)
    expect(isPushEndpoint('http://fcm.googleapis.com/fcm/send/abc')).toBe(false)
    expect(isPushEndpoint('https://evil.example/fcm.googleapis.com')).toBe(false)
    expect(isPushEndpoint('https://notpush.apple.com.evil.example/')).toBe(false)
  })
})
