// Same-origin forward of CYID's shared account menu, left navigation and appearance switch (CONSUMER_INTEGRATION_STANDARD sections 22-24).
// Public route (no login). The browser never talks to CYID; the program text exists only in CYID.
// A brand-new Request goes to the IDENTITY binding carrying only If-None-Match: never cookies, Authorization or session headers.
const PUBLIC_PREFIX = '/_cyid';
/** Shared CYID components this site uses: account menu (section 22), left navigation (section 23), appearance switch (section 24). Nothing else is forwarded. */
const SHARED_UI_PATHS = new Set(['/_cyid/ui/account-menu/v1.js', '/_cyid/ui/side-nav/v1.js', '/_cyid/ui/theme-switch/v1.js']);
export const isSharedUiPath = pathname => SHARED_UI_PATHS.has(pathname);
const TIMEOUT_MS = 3000;

const plain = (status, extra = {}) => new Response(status === 502 ? 'Bad Gateway' : 'Method Not Allowed', {
  status,
  headers: {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra}
});

export async function handleSharedUiRoute(request, env, pathname) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, {allow: 'GET, HEAD'});
  if (!env.IDENTITY || typeof env.IDENTITY.fetch !== 'function') return plain(502);

  const headers = new Headers();
  const etag = request.headers.get('if-none-match');
  if (etag && etag.length <= 256) headers.set('if-none-match', etag);

  const controller = new AbortController();
  let timer;
  let response;
  try {
    const providerRequest = new Request(`https://cyid.internal${pathname.slice(PUBLIC_PREFIX.length)}`, {method: 'GET', headers, signal: controller.signal});
    const timeout = new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('timeout')); }, TIMEOUT_MS); });
    response = await Promise.race([Promise.resolve().then(() => env.IDENTITY.fetch(providerRequest)), timeout]);
  } catch {
    return plain(502);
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
