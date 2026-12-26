import test from 'node:test';
import assert from 'node:assert/strict';
import {createFakeBucket, createTestEnv} from './support/env.js';
import {APPLICATION_ID} from './support/fake-identity.js';

const STATE_COOKIE = '__Host-cyis_sso_state';
const cookieNamed = (response, name) => response.headers.getSetCookie().find(c => c.startsWith(name + '='));
const pairOf = setCookie => setCookie.split(';')[0];

test('未登入：首頁 303 到 CY Web 並帶 state cookie；API 與共用素材回 401', async () => {
  const t = createTestEnv();
  for (const path of ['/', '/index.html']) {
    const response = await t.call('GET', path);
    assert.equal(response.status, 303);
    const location = new URL(response.headers.get('location'));
    assert.equal(location.origin + location.pathname, 'https://portal.example.test/sso');
    assert.equal(location.searchParams.get('app'), APPLICATION_ID);
    assert.match(location.searchParams.get('state'), /^[A-Za-z0-9_-]{43}$/);
    const cookie = cookieNamed(response, STATE_COOKIE);
    for (const part of ['HttpOnly', 'Secure', 'SameSite=Lax', 'Path=/', 'Max-Age=600']) assert(cookie.includes(part), part);
  }
  for (const path of ['/api/me', '/templates/studio/manifest.json', '/templates/studio/logo.png']) {
    const response = await t.call('GET', path);
    assert.equal(response.status, 401, path);
    assert.deepEqual(await response.json(), {error: '尚未登入。', code: 'AUTH_REQUIRED'});
  }
});

test('登入流程：回跳兌換後設定 cyis_session，首頁帶安全標頭，/api/me 回本人', async () => {
  const t = createTestEnv();
  const start = await t.call('GET', '/');
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const stateCookie = pairOf(cookieNamed(start, STATE_COOKIE));
  const code = t.identity.issueCode('0007');
  const callback = await t.call('GET', `/auth/sso/callback?code=${code}&state=${state}`, {cookie: stateCookie});
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.get('location'), '/');
  const session = pairOf(cookieNamed(callback, 'cyis_session'));

  const home = await t.call('GET', '/', {cookie: session});
  assert.equal(home.status, 200);
  assert.match(await home.text(), /商品圖套版工具/);
  assert.match(home.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(home.headers.get('cache-control'), 'no-store');
  assert.equal(home.headers.get('x-frame-options'), 'DENY');

  const me = await t.call('GET', '/api/me', {cookie: session});
  assert.deepEqual(await me.json(), {employeeNo: '0007', displayName: '員工0007', workspaceRole: 'USER'});
});

test('state 不符或缺 cookie 時不兌換', async () => {
  const t = createTestEnv();
  const code = t.identity.issueCode();
  const response = await t.call('GET', `/auth/sso/callback?code=${code}&state=${'a'.repeat(43)}`);
  assert.equal(response.status, 400);
  assert.equal(t.identity.calls.includes('/v1/identity/sso/handoff/redeem'), false);
});

test('已登入才拿得到共用素材，且不允許共用快取', async () => {
  const t = createTestEnv();
  const cookie = t.identity.cookieFor();
  const manifest = await t.call('GET', '/templates/studio/manifest.json', {cookie});
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await manifest.json(), {version:1,assets:[],layouts:[]});
  assert.equal((await t.call('POST', '/templates/studio/manifest.json', {cookie})).status, 405);
  assert.equal((await t.call('GET', '/templates/missing.png', {cookie})).headers.get('cache-control'), 'no-store');
});

test('一般網頁檔案不需登入（只有程式外殼，沒有公司素材）', async () => {
  const t = createTestEnv();
  for (const path of ['/app.js', '/compose.js', '/styles.css', '/icon.svg', '/icon-256.png']) {
    assert.equal((await t.call('GET', path)).status, 200, path);
  }
});

test('CY ID 故障：API 回 503 且保留 cookie；登出清除 cookie 並呼叫 provider', async () => {
  const t = createTestEnv();
  const cookie = t.identity.cookieFor();
  const original = t.identity.fetch;
  t.identity.fetch = async () => new Response('{}', {status: 503});
  const down = await t.call('GET', '/api/me', {cookie});
  assert.equal(down.status, 503);
  assert.equal(down.headers.get('set-cookie'), null);
  t.identity.fetch = original;

  const logout = await t.call('POST', '/api/auth/logout', {cookie});
  assert.equal(logout.status, 303);
  assert.equal(logout.headers.get('location'), '/auth/signed-out');
  assert(cookieNamed(logout, 'cyis_session').includes('Max-Age=0'));
  assert(t.identity.calls.includes('/v1/identity/logout'));
  assert.equal((await t.call('GET', '/api/me', {cookie})).status, 401);
});

test('私有 R2：登入後優先讀 bucket，沒有的檔案退回內建佔位檔；未登入不讀 bucket', async () => {
  const bucket = createFakeBucket({
     'studio/manifest.json': {body: '{"version":1,"assets":[],"layouts":[{"id":"real"}]}', type: 'application/json'},
    'studio/logo.png': {body: 'PNGDATA'}
  });
  const t = createTestEnv({bucket});

  assert.equal((await t.call('GET', '/templates/studio/logo.png')).status, 401);
  assert.deepEqual(bucket.reads, []);

  const cookie = t.identity.cookieFor();
  const manifest = await t.call('GET', '/templates/studio/manifest.json', {cookie});
  assert.equal(manifest.status, 200);
  assert.deepEqual((await manifest.json()).layouts, [{id: 'real'}]);
  assert.equal(manifest.headers.get('cache-control'), 'no-store');

  const badge = await t.call('GET', '/templates/studio/logo.png', {cookie});
  assert.equal(badge.status, 200);
  assert.equal(badge.headers.get('content-type'), 'image/png');
  assert.equal(await badge.text(), 'PNGDATA');
  const head = await t.call('HEAD', '/templates/studio/logo.png', {cookie});
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '7');

  assert.equal((await t.call('GET', '/templates/missing.png', {cookie})).status, 404);

  for (const path of ['/templates/', '/templates/a//b.png', '/templates/%2e%2e%2findex.html', '/templates/a%5cb.png']) {
    const before = bucket.reads.length;
    assert.equal((await t.call('GET', path, {cookie})).status, 404, path);
    assert.equal(bucket.reads.length, before, path);
  }
});

test('共用帳號選單：不需登入，同源轉送 CYID 元件，只帶 If-None-Match，不帶 cookie 與憑證', async () => {
  const t = createTestEnv();
  const cookie = t.identity.cookieFor('0001');
  const response = await t.call('GET', '/_cyid/ui/account-menu/v1.js', {
    cookie, headers: {authorization: 'Bearer secret', 'x-identity-application': APPLICATION_ID, 'if-none-match': '"old"'}
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), 'export const MENU = 1;');
  assert.equal(response.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(response.headers.get('etag'), '"menu-v1"');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.deepEqual(t.identity.uiRequests.at(-1), ['if-none-match']);
  assert.equal(t.identity.calls.includes('/v1/identity/session/resolve'), false);

  const anonymous = await t.call('GET', '/_cyid/ui/account-menu/v1.js');
  assert.equal(anonymous.status, 200);
  assert.deepEqual(t.identity.uiRequests.at(-1), []);
  const head = await t.call('HEAD', '/_cyid/ui/account-menu/v1.js');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal((await t.call('POST', '/_cyid/ui/account-menu/v1.js')).status, 405);
});

test('共用帳號選單：If-None-Match 命中回 304；provider 失敗、錯誤或逾時回 502', async () => {
  const t = createTestEnv();
  const cached = await t.call('GET', '/_cyid/ui/account-menu/v1.js', {headers: {'if-none-match': '"menu-v1"'}});
  assert.equal(cached.status, 304);
  assert.equal(cached.headers.get('etag'), '"menu-v1"');
  assert.equal(await cached.text(), '');
  for (const mode of ['down', 'error']) {
    t.identity.state.ui = mode;
    const response = await t.call('GET', '/_cyid/ui/account-menu/v1.js');
    assert.equal(response.status, 502, mode);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await response.text(), /cyid|workers\.dev/i);
  }
  t.identity.state.ui = 'hang';
  const started = Date.now();
  const timedOut = await t.call('GET', '/_cyid/ui/account-menu/v1.js');
  assert.equal(timedOut.status, 502);
  assert(Date.now() - started < 4500);
  delete t.env.IDENTITY;
  assert.equal((await t.call('GET', '/_cyid/ui/account-menu/v1.js')).status, 502);
});

test('首頁以共用元件 <cy-account-menu> 取代自製帳號選單', async () => {
  const {readFileSync} = await import('node:fs');
  const read = f => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
  const html = read('index.html');
  assert.match(html, /<script type="module" src="\/_cyid\/ui\/account-menu\/v1\.js">/);
  assert.match(html, /<cy-account-menu id="account-menu" compact="auto">/);
  assert.match(html, /<form method="post" action="\/api\/auth\/logout"[^>]*id="logout-form"/);
  assert.doesNotMatch(html, /account-trigger|account-popover|id="avatar"|popovertarget="user"/);
  assert.doesNotMatch(html, /https?:\/\/[^"']*workers\.dev/);
  const css = read('styles.css');
  assert.doesNotMatch(css, /account-trigger|account-popover|account-role|\.avatar|--gold|--copper/);
  const js = read('app.js');
  assert.match(js, /addEventListener\('cy-account-logout'/);
  assert.match(js, /setAttribute\('display-name',me\.displayName\)/);
  assert.match(js, /setAttribute\('role',me\.workspaceRole\|\|'USER'\)/);
  assert.doesNotMatch(js, /\$\('avatar'\)|\$\('account'\)/);
});

test('共用左邊目錄：同源轉送 CYID 元件，不帶 cookie；網頁不留自己的一份', async () => {
  const t = createTestEnv();
  const response = await t.call('GET', '/_cyid/ui/side-nav/v1.js', {cookie: t.identity.cookieFor('0001')});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('etag'), '"menu-v1"');
  assert.deepEqual(t.identity.uiRequests.at(-1), []);
  assert.equal(t.identity.calls.at(-1), '/ui/side-nav/v1.js');
  assert.equal(t.identity.calls.includes('/v1/identity/session/resolve'), false);
  const {readFileSync} = await import('node:fs');
  const read = f => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8');
  assert.match(read('index.html'), /<cy-side-nav id="nav" app-name="商品圖套版工具" accent="rose">/);
  assert.doesNotMatch(read('index.html') + read('styles.css'), /nav-item|志遠企業管理系統|brand-(name|mark|org)/);
});

test('深淺色切換：同源轉送共用元件；第一次繪製前先套用上次的選擇', async () => {
  const t = createTestEnv();
  assert.equal((await t.call('GET', '/_cyid/ui/theme-switch/v1.js')).status, 200);
  assert.equal(new URL(t.identity.calls.at(-1), 'https://cyid.internal').pathname, '/ui/theme-switch/v1.js');
  const {readFileSync} = await import('node:fs');
  const read = f => readFileSync(new URL('../public/' + f, import.meta.url), 'utf8'), html = read('index.html');
  assert.match(html, /<cy-theme-switch slot="appearance" cookie="cyimg-ui-theme"><\/cy-theme-switch>/);
  assert(html.indexOf('src="/theme.js"') < html.indexOf('href="/styles.css"'));
  assert.match(read('theme.js'), /cyimg-ui-theme=\(light\|dark\)/);
  assert.match(read('styles.css'), /:root\[data-cy-theme="dark"\]/);
});
