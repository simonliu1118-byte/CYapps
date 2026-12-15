// CYImageStudio Worker. It only checks sign-in and serves files: images are composed in the browser, and nothing is
// stored on the server (no D1, KV or R2). Sign-in goes through the CY Web portal (src/sso.js), as in CYPriceDesk.
//
// What the Worker gates (wrangler.template.jsonc lists the same paths in assets.run_worker_first):
// - `/` and `/index.html`: signed out → redirect to CY Web;
// - `/api/*`: signed out → 401 JSON;
// - `/templates/*`: shared base images, badges and default layouts. Company artwork must not be downloadable
//   without signing in, so these files are served only after the session resolves.
// Everything else under public/ (shell script, styles, icon, release.json) is generic and served directly.
import {clearProviderSessionCookie, logoutCyid, resolveIdentitySession} from './identity.js';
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
      return privateAsset(await env.ASSETS.fetch(request));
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
const privateAsset = response => withSecurityHeaders(response, response.ok ? 'private, max-age=3600' : 'no-store');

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
