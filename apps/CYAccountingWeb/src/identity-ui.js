/**
 * Shared account menu `<cy-account-menu>` (CYID CONSUMER_INTEGRATION_STANDARD §22, docs/SHARED_ACCOUNT_MENU.md).
 *
 * The component code lives only in CYID. This route forwards it same-origin through the private IDENTITY binding so the
 * browser never talks to CYID directly. It is public (no login), so:
 *  - the provider request is brand new and carries only If-None-Match; Cookie, Authorization, application and
 *    session headers are never forwarded;
 *  - only Content-Type, Cache-Control and ETag (and 304) come back, plus nosniff; the provider address is never exposed;
 *  - provider failure or timeout is a plain 502 (the page keeps its own name + 登出 fallback).
 */
export const ACCOUNT_MENU_PUBLIC_PATH = '/_cyid/ui/account-menu/v1.js';
const PROVIDER_URL = 'https://cyid.internal/ui/account-menu/v1.js';
const TIMEOUT_MS = 3_000;
const MAX_ETAG_LENGTH = 256;

function plain(status, extra = {}) {
  return new Response(status === 405 ? 'Method Not Allowed' : 'Bad Gateway', {
    status,
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff',
      ...extra
    }
  });
}

async function fetchProvider(binding, request) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      (async () => {
        const response = await binding.fetch(new Request(request, { signal: controller.signal }));
        const body = await response.arrayBuffer();
        return new Response([204, 205, 304].includes(response.status) ? null : body, {
          status: response.status,
          headers: response.headers
        });
      })(),
      new Promise(resolve => { timer = setTimeout(() => { controller.abort(); resolve(null); }, TIMEOUT_MS); })
    ]);
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Returns a Response for the account-menu path, or null when the path is not ours. */
export async function handleAccountMenuAsset(request, env, url) {
  if (url.pathname !== ACCOUNT_MENU_PUBLIC_PATH) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, { allow: 'GET, HEAD' });
  if (!env?.IDENTITY || typeof env.IDENTITY.fetch !== 'function') return plain(502);

  const headers = new Headers();
  const etag = request.headers.get('if-none-match');
  if (etag && etag.length <= MAX_ETAG_LENGTH) headers.set('if-none-match', etag);
  const response = await fetchProvider(env.IDENTITY, new Request(PROVIDER_URL, { method: 'GET', headers }));
  if (!response || (response.status !== 200 && response.status !== 304)) return plain(502);

  const out = new Headers({ 'x-content-type-options': 'nosniff' });
  out.set('cache-control', response.headers.get('cache-control') || 'public, max-age=300');
  const tag = response.headers.get('etag');
  if (tag) out.set('etag', tag);
  if (response.status === 304) return new Response(null, { status: 304, headers: out });
  out.set('content-type', response.headers.get('content-type') || 'text/javascript; charset=utf-8');
  return new Response(request.method === 'HEAD' ? null : response.body, { status: 200, headers: out });
}
