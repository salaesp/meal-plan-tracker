// Genera las claves VAPID de los recordatorios. Se cargan como secretos en
// Cloudflare (VAPID_PUBLIC_KEY y VAPID_PRIVATE_KEY) o en .dev.vars.
const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign'])
const raw = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey))
const publicKey = Buffer.from(raw).toString('base64url')
const privateKey = (await crypto.subtle.exportKey('jwk', pair.privateKey)).d
console.log(`VAPID_PUBLIC_KEY=${publicKey}\nVAPID_PRIVATE_KEY=${privateKey}`)
