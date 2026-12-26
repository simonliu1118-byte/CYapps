// Shared components `<cy-account-menu>`, `<cy-side-nav>`, `<cy-theme-switch>` (CYID CONSUMER_INTEGRATION_STANDARD sections 22-24). The code lives only in CYID; this
// Worker forwards it same-origin so the page keeps `script-src 'self'` and never learns the CYID address. Public route
// (no sign-in needed). A fresh Request goes to the provider with at most If-None-Match: never cookies, Authorization or
// any session/identity header. Provider failure or timeout is 502 (the page keeps a plain name + logout fallback).
const PUBLIC_PREFIX = '/_cyid';
/** Shared CYID components this site uses: account menu (section 22), left navigation (section 23), appearance switch (section 24). Nothing else is forwarded. */
const SHARED_UI_PATHS = new Set(['/_cyid/ui/account-menu/v1.js', '/_cyid/ui/side-nav/v1.js', '/_cyid/ui/theme-switch/v1.js']);
export const isSharedUiPath = pathname => SHARED_UI_PATHS.has(pathname);
const TIMEOUT_MS = 3000;

function plain(status, extra = {}) {
  return new Response(status === 502 ? 'Bad Gateway' : 'Method Not Allowed', {
    status,
    headers: {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra}
  });
}

export async function handleSharedUiRoute(request, env, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, {allow: 'GET, HEAD'});
  if (!env.IDENTITY || typeof env.IDENTITY.fetch !== 'function') return plain(502);

  const headers = new Headers();
  const etag = request.headers.get('if-none-match');
  if (etag && etag.length <= 256) headers.set('if-none-match', etag);
  const controller = new AbortController();
  let timer;
  let response = null;
  try {
    response = await Promise.race([
      Promise.resolve().then(() => env.IDENTITY.fetch(new Request(`https://cyid.internal${pathname.slice(PUBLIC_PREFIX.length)}`, {method: 'GET', headers, signal: controller.signal}))),
      new Promise(resolve => { timer = setTimeout(() => { controller.abort(); resolve(null); }, TIMEOUT_MS); })
    ]);
  } catch {
    response = null;
  } finally {
    clearTimeout(timer);
  }
  if (!response || (response.status !== 200 && response.status !== 304)) return plain(502);

  const out = new Headers({'x-content-type-options': 'nosniff'});
  out.set('cache-control', response.headers.get('cache-control') ?? 'public, max-age=300');
  const tag = response.headers.get('etag');
  if (tag) out.set('etag', tag);
  if (response.status === 304) return new Response(null, {status: 304, headers: out});
  out.set('content-type', response.headers.get('content-type') ?? 'text/javascript; charset=utf-8');
  return new Response(request.method === 'HEAD' ? null : response.body, {status: 200, headers: out});
}
