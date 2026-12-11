// V3.2.0 Build 2: the V3.1 cross-device Work Item report was removed.
// Every old endpoint answers 410 WORK_ITEMS_RETIRED before any Device or
// Employee authentication, whatever the old feature flag/schema marker says.
import assert from 'node:assert/strict';
import { build } from 'esbuild';

const result = await build({ entryPoints: ['src/app.ts'], bundle: true, write: false, format: 'esm', platform: 'node',
  plugins: [{ name: 'worker-entrypoint-test', setup(b) {
    b.onResolve({ filter: /^cloudflare:workers$/ }, () => ({ path: 'workers', namespace: 'test-runtime' }));
    b.onLoad({ filter: /.*/, namespace: 'test-runtime' }, () => ({ contents: 'export class WorkerEntrypoint { constructor(ctx, env) { this.env = env; } }', loader: 'js' })); } }] });
const { default: app } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString('base64')}`);

const env = { CYID_ENABLED: 'true', SCHEMA_VERSION: '22', IDENTITY_APPLICATION_ID: 'CYINVOICE', IDENTITY_WORKSPACE_ID: 'ws_identity',
  IDENTITY_CYINVOICE_WORKSPACE_ID: 'ws_invoice', IDENTITY: { fetch: async () => { throw new Error('retired routes must not reach identity'); } } };
for (const path of ['get', 'list', 'create', 'report-upload-issue', 'transition'])
  for (const flag of ['true', undefined]) {
    const response = await app.fetch(new Request(`https://invoice.example.test/v1/work-items/${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }),
      { ...env, WORK_ITEMS_ENABLED: flag });
    assert.equal(response.status, 410, path);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.equal(body.ok, false);
    assert.equal(body.error.code, 'WORK_ITEMS_RETIRED');
  }
console.log('PASS retired work item endpoints answer 410 WORK_ITEMS_RETIRED');
