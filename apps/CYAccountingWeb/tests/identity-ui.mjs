import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import app from '../src/app.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PATH = '/_cyid/ui/account-menu/v1.js';
const SCRIPT = 'export const marker = "cy-account-menu";\n';

function makeEnv(respond) {
  const calls = [];
  return {
    calls,
    env: {
      CYID_WORKSPACE_ID: 'workspace-ci-placeholder', CYID_APPLICATION_ID: 'cyacc_ci',
      CYWEB_PORTAL_URL: 'https://portal.example.test/',
      ASSETS: { async fetch() { return new Response('static-asset'); } },
      IDENTITY: { async fetch(request) { calls.push({ url: request.url, method: request.method, headers: Object.fromEntries(request.headers) }); return respond(request); } }
    }
  };
}
const ok = () => new Response(SCRIPT, { status: 200, headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=300', etag: '"v1"', 'access-control-allow-origin': '*', 'set-cookie': 'leak=1', 'x-internal': 'secret' } });
const get = (env, init = {}, method = 'GET') => app.fetch(new Request('https://acc.example.test' + PATH, { method, ...init }), env);

// Forwards to the provider path through the binding; no login needed; only safe headers come back.
{
  const { env, calls } = makeEnv(ok);
  const response = await get(env, { headers: { cookie: 'cyaccounting_session=cyid_' + 'a'.repeat(64), authorization: 'Bearer secret', 'x-identity-application': 'CYACC', 'cf-connecting-ip': '1.2.3.4', 'x-request-id': 'r1' } });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), SCRIPT);
  assert.equal(response.headers.get('content-type'), 'text/javascript; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'public, max-age=300');
  assert.equal(response.headers.get('etag'), '"v1"');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(response.headers.get('set-cookie'), null);
  assert.equal(response.headers.get('x-internal'), null);
  assert.equal(calls.length, 1, 'one provider call, no session resolve');
  assert.equal(new URL(calls[0].url).pathname, '/ui/account-menu/v1.js');
  assert.equal(calls[0].method, 'GET');
  for (const name of ['cookie', 'authorization', 'x-identity-application', 'cf-connecting-ip', 'x-request-id']) assert.equal(calls[0].headers[name], undefined, `${name} must not be forwarded`);
}

// Only If-None-Match is forwarded; 304 passes through without a body.
{
  const { env, calls } = makeEnv(request => request.headers.get('if-none-match') === '"v1"'
    ? new Response(null, { status: 304, headers: { etag: '"v1"', 'cache-control': 'public, max-age=300' } }) : ok());
  const response = await get(env, { headers: { 'if-none-match': '"v1"', cookie: 'x=y' } });
  assert.equal(response.status, 304);
  assert.equal(await response.text(), '');
  assert.equal(response.headers.get('etag'), '"v1"');
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(calls[0].headers['if-none-match'], '"v1"');
  assert.equal(calls[0].headers.cookie, undefined);
  const oversized = await get(makeEnv(ok).env, { headers: { 'if-none-match': '"' + 'a'.repeat(300) + '"' } });
  assert.equal(oversized.status, 200);
}

// HEAD returns headers only; other methods are rejected before the provider is called.
{
  const { env, calls } = makeEnv(ok);
  const head = await get(env, {}, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(await head.text(), '');
  assert.equal(head.headers.get('content-type'), 'text/javascript; charset=utf-8');
  const post = await get(env, { body: 'x' }, 'POST');
  assert.equal(post.status, 405);
  assert.equal(post.headers.get('allow'), 'GET, HEAD');
  assert.equal(calls.length, 1);
}

// Provider failure, bad status, missing binding and timeout are all a plain 502 that never mentions the provider.
{
  for (const respond of [() => new Response('boom', { status: 500 }), () => new Response('nf', { status: 404 }), () => { throw new Error('binding down'); }]) {
    const response = await get(makeEnv(respond).env);
    assert.equal(response.status, 502);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(await response.text(), 'Bad Gateway');
  }
  const { env } = makeEnv(ok);
  delete env.IDENTITY;
  assert.equal((await get(env)).status, 502);
  const slow = makeEnv(request => new Promise((resolve, reject) => { request.signal?.addEventListener('abort', () => reject(new Error('aborted'))); }));
  const started = Date.now();
  const timedOut = await get(slow.env);
  assert.equal(timedOut.status, 502);
  assert.ok(Date.now() - started < 4500, 'forward gives up after about three seconds');
}

// Wiring: both Worker templates answer /_cyid/* before static assets; the page loads the module once.
for (const template of ['wrangler.template.jsonc', 'wrangler.cyid-development.template.jsonc']) {
  assert.match(fs.readFileSync(path.join(ROOT, template), 'utf8'), /"\/_cyid\/\*"/, `${template} routes /_cyid/* to the Worker first`);
}
const workerSource = fs.readFileSync(path.join(ROOT, 'src/app.js'), 'utf8');
assert.ok(workerSource.indexOf('handleAccountMenuAsset') < workerSource.indexOf("startsWith('/auth/sso/')"), 'account-menu forward is answered before any session handling');
assert.doesNotMatch(fs.readFileSync(path.join(ROOT, 'src/identity-ui.js'), 'utf8'), /workers\.dev/, 'provider hostname is never written into the Worker');
assert.equal(fs.existsSync(path.join(ROOT, 'public/_cyid')), false, 'no committed copy of the component');

console.log('Shared account menu forward checks passed.');
