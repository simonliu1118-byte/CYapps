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
  for (const path of ['/api/me', '/templates/manifest.json', '/templates/placeholder/background.svg']) {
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
  const manifest = await t.call('GET', '/templates/manifest.json', {cookie});
  assert.equal(manifest.status, 200);
  assert.equal(manifest.headers.get('cache-control'), 'private, max-age=3600');
  const background = await t.call('GET', '/templates/placeholder/background.svg', {cookie});
  assert.equal(background.status, 200);
  assert.equal((await t.call('POST', '/templates/manifest.json', {cookie})).status, 405);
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
    'manifest.json': {body: '{"platforms":[],"templates":[{"id":"real"}]}', type: 'application/json'},
    'badges/gold.png': {body: 'PNGDATA'}
  });
  const t = createTestEnv({bucket});

  assert.equal((await t.call('GET', '/templates/badges/gold.png')).status, 401);
  assert.deepEqual(bucket.reads, []);

  const cookie = t.identity.cookieFor();
  const manifest = await t.call('GET', '/templates/manifest.json', {cookie});
  assert.equal(manifest.status, 200);
  assert.deepEqual((await manifest.json()).templates, [{id: 'real'}]);
  assert.equal(manifest.headers.get('cache-control'), 'private, max-age=3600');

  const badge = await t.call('GET', '/templates/badges/gold.png', {cookie});
  assert.equal(badge.status, 200);
  assert.equal(badge.headers.get('content-type'), 'image/png');
  assert.equal(await badge.text(), 'PNGDATA');
  const head = await t.call('HEAD', '/templates/badges/gold.png', {cookie});
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '7');

  const placeholder = await t.call('GET', '/templates/placeholder/background.svg', {cookie});
  assert.equal(placeholder.status, 200);
  assert.match(placeholder.headers.get('content-type'), /svg/);
  assert.equal((await t.call('GET', '/templates/missing.png', {cookie})).status, 404);

  for (const path of ['/templates/', '/templates/a//b.png', '/templates/%2e%2e%2findex.html', '/templates/a%5cb.png']) {
    const before = bucket.reads.length;
    assert.equal((await t.call('GET', path, {cookie})).status, 404, path);
    assert.equal(bucket.reads.length, before, path);
  }
});
