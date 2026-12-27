// 加密要存進 D1 的授權，以及替給 GPT 看的商品照網址簽章。唯一的金鑰是 Worker secret CYPD_VAULT_KEY，兩種用途各自衍生，
// 不會互通。金鑰、授權原文不得寫進紀錄、audit、錯誤訊息或回應。
const encoder = new TextEncoder(), decoder = new TextDecoder();
const toText = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const toBytes = text => Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), c => c.charCodeAt(0));

export const vaultReady = env => String(env.CYPD_VAULT_KEY ?? '').length >= 32;

async function keyFor(env, purpose, algorithm, usages) {
  if (!vaultReady(env)) throw new Error('vault key not set');
  const master = await crypto.subtle.importKey('raw', encoder.encode(env.CYPD_VAULT_KEY), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(32), info: encoder.encode(`cypricedesk:${purpose}`)}, master, algorithm, false, usages);
}
const sealKey = env => keyFor(env, 'credentials', {name: 'AES-GCM', length: 256}, ['encrypt', 'decrypt']);
const signKey = env => keyFor(env, 'photo-link', {name: 'HMAC', hash: 'SHA-256', length: 256}, ['sign', 'verify']);

/** Encrypts a JSON value; `name` is bound to it, so one credential cannot be read back as another. */
export async function seal(env, name, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({name: 'AES-GCM', iv, additionalData: encoder.encode(name)}, await sealKey(env), encoder.encode(JSON.stringify(value)));
  return `${toText(iv)}.${toText(data)}`;
}
/** The value, or null when it cannot be read (another key, damaged). */
export async function unseal(env, name, text) {
  try {
    const [iv, data] = text.split('.').map(toBytes);
    return JSON.parse(decoder.decode(await crypto.subtle.decrypt({name: 'AES-GCM', iv, additionalData: encoder.encode(name)}, await sealKey(env), data)));
  } catch { return null; }
}

export async function signToken(env, value) {
  const body = toText(encoder.encode(JSON.stringify(value)));
  return `${body}.${toText(await crypto.subtle.sign('HMAC', await signKey(env), encoder.encode(body)))}`;
}
export async function readToken(env, token) {
  try {
    const [body, signature] = token.split('.');
    return await crypto.subtle.verify('HMAC', await signKey(env), toBytes(signature), encoder.encode(body)) ? JSON.parse(decoder.decode(toBytes(body))) : null;
  } catch { return null; }
}
