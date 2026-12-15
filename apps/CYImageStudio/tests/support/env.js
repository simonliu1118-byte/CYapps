// Test environment: the real Worker with a fake IDENTITY binding and an ASSETS stand-in that serves public/.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createFakeIdentity, APPLICATION_ID, WORKSPACE_ID} from './fake-identity.js';
import worker from '../../src/index.js';

export const ORIGIN = 'https://images.example.test';
export const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));
const TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.json': 'application/json', '.png': 'image/png'};

const ASSETS = {
  async fetch(request) {
    const file = path.join(PUBLIC_DIR, decodeURIComponent(new URL(request.url).pathname));
    if (!file.startsWith(PUBLIC_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return new Response('not found', {status: 404});
    return new Response(fs.readFileSync(file), {headers: {'content-type': TYPES[path.extname(file)] || 'application/octet-stream'}});
  }
};

// Read-only stand-in for the private R2 bucket (TEMPLATE_BUCKET): only get/head, as the Worker uses.
export function createFakeBucket(files = {}) {
  const objects = new Map(Object.entries(files).map(([key, {body, type}]) => [key, {body: new TextEncoder().encode(body), type}]));
  const reads = [];
  const meta = (key, value) => ({
    key, size: value.body.byteLength, httpEtag: `"${key.length}-${value.body.byteLength}"`,
    writeHttpMetadata(headers) { if (value.type) headers.set('content-type', value.type); }
  });
  return {
    reads,
    async get(key) { reads.push(key); const v = objects.get(key); return v ? {...meta(key, v), body: v.body} : null; },
    async head(key) { reads.push(key); const v = objects.get(key); return v ? meta(key, v) : null; }
  };
}

export function createTestEnv({bucket} = {}) {
  const identity = createFakeIdentity();
  const env = {ASSETS, IDENTITY: identity, ...(bucket ? {TEMPLATE_BUCKET: bucket} : {}), CYID_APPLICATION_ID: APPLICATION_ID, CYID_WORKSPACE_ID: WORKSPACE_ID,
    CYWEB_PORTAL_URL: 'https://portal.example.test/'};
  const call = (method, pathname, {cookie, headers = {}} = {}) => worker.fetch(new Request(ORIGIN + pathname, {
    method, redirect: 'manual', headers: {...(cookie ? {cookie} : {}), 'cf-connecting-ip': '203.0.113.9', ...headers}
  }), env);
  return {env, identity, call};
}
