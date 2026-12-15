import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {PUBLIC_DIR} from './support/env.js';
import {fitFontSize} from '../public/compose.js';

test('新版內建清單只提供空白版型與素材集合', () => {
  const pathName=path.join(PUBLIC_DIR, 'templates/studio/manifest.json');
  assert.deepEqual(JSON.parse(fs.readFileSync(pathName, 'utf8')), {version:1,assets:[],layouts:[]});
});

test('文字自動縮小到放得進寬度', () => {
  const measure = (text, size) => text.length * size;
  assert.equal(fitFontSize(measure, '短', 96, 960), 96);
  assert.equal(fitFontSize(measure, '一二三四五六七八九十十一十二', 96, 960), 68);
  assert.equal(fitFontSize(measure, 'x'.repeat(1000), 96, 960), 12);
});
