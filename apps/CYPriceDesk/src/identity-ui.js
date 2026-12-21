// Same-origin forward of CYID's shared account menu module (CONSUMER_INTEGRATION_STANDARD section 22).
// Public route (no login). The browser never talks to CYID; the program text exists only in CYID.
// A brand-new Request goes to the IDENTITY binding carrying only If-None-Match: never cookies, Authorization or session headers.
export const ACCOUNT_MENU_PUBLIC_PATH = '/_cyid/ui/account-menu/v1.js';
const PROVIDER_PATH = '/ui/account-menu/v1.js';
const TIMEOUT_MS = 3000;

const plain = (status, extra = {}) => new Response(status === 502 ? 'Bad Gateway' : 'Method Not Allowed', {
  status,
  headers: {'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra}
});

export async function handleAccountMenuModule(request, env) {
  if (request.method !== 'GET' && request.method !== 'HEAD') return plain(405, {allow: 'GET, HEAD'});
  if (!env.IDENTITY || typeof env.IDENTITY.fetch !== 'function') return plain(502);

  const headers = new Headers();
  const etag = request.headers.get('if-none-match');
  if (etag && etag.length <= 256) headers.set('if-none-match', etag);

  const controller = new AbortController();
  let timer;
  let response;
  try {
    const providerRequest = new Request(`https://cyid.internal${PROVIDER_PATH}`, {method: 'GET', headers, signal: controller.signal});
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
