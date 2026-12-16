import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {PUBLIC_DIR} from './support/env.js';

test('新版內建清單只提供空白版型與素材集合', () => {
  const pathName=path.join(PUBLIC_DIR, 'templates/studio/manifest.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(pathName, 'utf8')), {version:1,assets:[],layouts:[]});
});
