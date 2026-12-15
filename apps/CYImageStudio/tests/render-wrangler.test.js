import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {renderWrangler} from '../scripts/render-wrangler.mjs';

const VALID = {
  CF_WORKER_NAME: 'cyimagestudio-ci', CF_IDENTITY_SERVICE: 'cyidentity-ci', CF_CYID_APPLICATION_ID: 'CYIMAGESTUDIO_CI',
  CF_CYID_WORKSPACE_ID: 'workspace-ci', CF_CYWEB_PORTAL_URL: 'https://portal.example.test/',
  CF_CYIMAGESTUDIO_CUSTOM_DOMAIN: 'images.example.com', CF_TEMPLATE_BUCKET: 'cyimagestudio-ci-templates'
};

test('部署設定：替換所有佔位值，只有素材用的 R2 bucket（沒有 D1／KV），素材路徑由 Worker 先檢查登入', () => {
  const out = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cyis-')), 'wrangler.jsonc');
  renderWrangler({env: VALID, outputPath: out});
  const text = fs.readFileSync(out, 'utf8');
  assert.doesNotMatch(text, /__CF_[A-Z0-9_]+__/);
  assert.doesNotMatch(text, /d1_databases|kv_namespaces/);
  assert.match(text, /"binding": "TEMPLATE_BUCKET",\s*"bucket_name": "cyimagestudio-ci-templates"/);
  assert.match(text, /"\/templates\/\*"/);
});

test('部署設定：缺值或格式錯誤時停止，錯誤訊息不含實際值', () => {
  const out = path.join(os.tmpdir(), 'cyis-unused.jsonc');
  assert.throws(() => renderWrangler({env: {...VALID, CF_WORKER_NAME: ''}, outputPath: out}), /Missing required deployment variable: CF_WORKER_NAME/);
  assert.throws(() => renderWrangler({env: {...VALID, CF_CYWEB_PORTAL_URL: 'http://secret-host.test/'}, outputPath: out}),
    error => !error.message.includes('secret-host'));
  assert.throws(() => renderWrangler({env: {...VALID, CF_TEMPLATE_BUCKET: ''}, outputPath: out}), /Missing required deployment variable: CF_TEMPLATE_BUCKET/);
  assert.throws(() => renderWrangler({env: {...VALID, CF_TEMPLATE_BUCKET: 'Secret_Bucket'}, outputPath: out}),
    error => error.message === 'CF_TEMPLATE_BUCKET has an invalid format.');
  assert.throws(() => renderWrangler({env: {...VALID, CF_IDENTITY_SERVICE: VALID.CF_WORKER_NAME}, outputPath: out}));
});
