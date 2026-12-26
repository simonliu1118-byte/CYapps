// CYImageStudio Worker. It only checks sign-in and serves files: images are composed in the browser, and the Worker
// writes nothing (no D1 or KV). Sign-in goes through the CY Web portal (src/sso.js), as in CYPriceDesk.
//
// What the Worker gates (wrangler.template.jsonc lists the same paths in assets.run_worker_first):
// - `/` and `/index.html`: signed out → redirect to CY Web;
// - `/api/*`: signed out → 401 JSON;
// - `/_cyid/ui/{account-menu,side-nav,theme-switch}/v1.js`: public same-origin forward of the shared components from CYID (src/identity-ui.js);
// - `/templates/*`: shared base images, badges and default layouts, served only after the session resolves.
//   CYapps is a public repository, so real company artwork is not in Git: it lives in a private R2 bucket (binding
//   `TEMPLATE_BUCKET`, read only) under the same key as the path after `/templates/`, e.g. `manifest.json`. A key that
//   is not in the bucket falls back to the placeholder files bundled in public/templates/, so the placeholder layout
//   keeps working before (and after) artwork is uploaded. An uploaded `manifest.json` replaces the bundled one.
// Everything else under public/ (shell script, styles, icon, release.json) is generic and served directly.
import {clearProviderSessionCookie, logoutCyid, resolveIdentitySession} from './identity.js';
import {handleSharedUiRoute, isSharedUiPath} from './identity-ui.js';
import {SIGNED_OUT_PATH, SSO_CALLBACK_PATH, SSO_START_PATH, errorPage, handleSsoCallback, safeReturnPath, signedOutPage, startSso} from './sso.js';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
export const TEMPLATE_PREFIX = '/templates/';

// Canvas reads images from this origin only (blob: for the user's own product photos and the exported PNG).
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; "
  + "font-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.protocol === 'http:' && !LOCAL_HOSTS.has(url.hostname)) {
      url.protocol = 'https:';
      return new Response(null, {status: 308, headers: {location: url.toString(), 'cache-control': 'no-store'}});
    }
    const {pathname} = url;
    const method = request.method;

    if (isSharedUiPath(pathname)) return handleSharedUiRoute(request, env, pathname);
    if (method === 'GET' && pathname === SSO_CALLBACK_PATH) return handleSsoCallback(request, env, url);
    if (method === 'GET' && pathname === SSO_START_PATH) return startSso(env, safeReturnPath(url.searchParams.get('next')));
    if (method === 'GET' && pathname === SIGNED_OUT_PATH) return signedOutPage();

    if ((pathname === '/' || pathname === '/index.html') && method === 'GET') {
      const resolved = await resolveIdentitySession(request, env);
      if (!resolved.ok) {
        if (resolved.status >= 500) return errorPage(503, '中央帳號服務目前無法驗證登入狀態，請稍後再試。');
        return startSso(env, '/', [clearProviderSessionCookie()]);
      }
      return asset(request, env, '/index.html');
    }

    if (pathname.startsWith(TEMPLATE_PREFIX)) {
      if (method !== 'GET' && method !== 'HEAD') return json({error: '不支援此操作'}, 405);
      const resolved = await resolveIdentitySession(request, env);
      if (!resolved.ok) return authFailure(resolved);
      return privateAsset(await templateFile(request, env, pathname));
    }

    if (!pathname.startsWith('/api/')) return noCache(await env.ASSETS.fetch(request));

    if (pathname === '/api/auth/logout' && method === 'POST') return handleLogout(request, env);

    const resolved = await resolveIdentitySession(request, env);
    if (!resolved.ok) return authFailure(resolved);
    const principal = resolved.principal;

    if (pathname === '/api/me' && method === 'GET') {
      return json({employeeNo: principal.employeeNo, displayName: principal.displayName, workspaceRole: principal.workspaceRole});
    }
    return json({error: '找不到此功能'}, 404);
  }
};

async function handleLogout(request, env) {
  await logoutCyid(request, env);
  return redirect(SIGNED_OUT_PATH, {'set-cookie': clearProviderSessionCookie()});
}

// A provider outage is not a rejection: keep the cookie and fail closed with 503.
const rejectedCookie = resolved => resolved.status >= 500 ? {} : {'set-cookie': clearProviderSessionCookie()};

function authFailure(resolved) {
  if (resolved.status >= 500) return json({error: '中央帳號服務目前無法驗證登入狀態。', code: 'IDENTITY_UNAVAILABLE'}, 503);
  return json({error: '尚未登入。', code: 'AUTH_REQUIRED'}, 401, rejectedCookie(resolved));
}

// Bucket first, then the bundled placeholder. Keys are the decoded path after /templates/; anything that could step
// outside that prefix is refused rather than normalised.
async function templateFile(request, env, pathname) {
  let key;
  try { key = decodeURIComponent(pathname.slice(TEMPLATE_PREFIX.length)); } catch { key = ''; }
  if (!key || key.startsWith('/') || key.includes('\\') || key.split('/').some(part => part === '' || part === '.' || part === '..')) {
    return new Response('not found', {status: 404});
  }
  if (env.TEMPLATE_BUCKET) {
    const object = request.method === 'HEAD' ? await env.TEMPLATE_BUCKET.head(key) : await env.TEMPLATE_BUCKET.get(key);
    if (object) {
      const headers = new Headers();
      object.writeHttpMetadata(headers);
      if (!headers.has('content-type')) headers.set('content-type', contentTypeFor(key));
      headers.set('etag', object.httpEtag);
      headers.set('content-length', String(object.size));
      return new Response(request.method === 'HEAD' ? null : object.body, {status: 200, headers});
    }
  }
  return env.ASSETS.fetch(request);
}

const CONTENT_TYPES = {json: 'application/json; charset=utf-8', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  webp: 'image/webp', svg: 'image/svg+xml', gif: 'image/gif'};
const contentTypeFor = key => CONTENT_TYPES[key.split('.').pop().toLowerCase()] || 'application/octet-stream';

async function asset(request, env, pathname) {
  const url = new URL(request.url);
  url.pathname = pathname;
  url.search = '';
  return noCache(await env.ASSETS.fetch(new Request(url.toString(), {method: 'GET', headers: request.headers})));
}

function withSecurityHeaders(response, cacheControl) {
  const headers = new Headers(response.headers);
  headers.set('cache-control', cacheControl);
  headers.set('strict-transport-security', 'max-age=31536000');
  headers.set('x-content-type-options', 'nosniff');
  if ((headers.get('content-type') || '').startsWith('text/html')) {
    headers.set('content-security-policy', PAGE_CSP);
    headers.set('x-frame-options', 'DENY');
    headers.set('referrer-policy', 'no-referrer');
  }
  return new Response(response.body, {status: response.status, statusText: response.statusText, headers});
}

const noCache = response => withSecurityHeaders(response, 'no-store');
// Signed-in browsers may keep shared artwork for a while; shared caches (CDN, proxies) must not.
const privateAsset = response => withSecurityHeaders(response, 'no-store');

function redirect(location, extraHeaders = {}) {
  return new Response(null, {
    status: 303,
    headers: {location, 'cache-control': 'no-store', 'strict-transport-security': 'max-age=31536000', ...extraHeaders}
  });
}

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'strict-transport-security': 'max-age=31536000',
      'x-content-type-options': 'nosniff',
      ...extraHeaders
    }
  });
}
