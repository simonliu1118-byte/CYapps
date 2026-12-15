import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {PUBLIC_DIR} from './support/env.js';
import {fitFontSize} from '../public/compose.js';

test('版型清單：每個版型的底圖都在 public/templates 底下且存在', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(PUBLIC_DIR, 'templates/manifest.json'), 'utf8'));
  assert(manifest.platforms.length > 0);
  for (const platform of manifest.platforms) assert(platform.width > 0 && platform.height > 0, platform.id);
  const ids = new Set();
  for (const template of manifest.templates) {
    assert(!ids.has(template.id), `duplicate ${template.id}`);
    ids.add(template.id);
    assert(template.background.startsWith('/templates/'), template.id);
    assert(fs.existsSync(path.join(PUBLIC_DIR, template.background)), template.background);
  }
});

test('文字自動縮小到放得進寬度', () => {
  const measure = (text, size) => text.length * size;
  assert.equal(fitFontSize(measure, '短', 96, 960), 96);
  assert.equal(fitFontSize(measure, '一二三四五六七八九十十一十二', 96, 960), 68);
  assert.equal(fitFontSize(measure, 'x'.repeat(1000), 96, 960), 12);
});
