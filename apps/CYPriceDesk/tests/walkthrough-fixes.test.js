// 走查修正（V1.10.1，Simon 2026-12-13）：新增第一筆手動比價後，「手動比價」開關要預設打開。
import test from 'node:test';
import assert from 'node:assert/strict';

// chart.js 經 ui.js 在載入時掛事件；這裡只測開關邏輯，給最小的 document 就好。
globalThis.document ??= {querySelectorAll: () => [], addEventListener: () => {}, getElementById: () => null};
const {syncEnabledLines} = await import('../public/chart.js');

test('第一次畫圖：預設線打開，中位數不開', () => {
  const state = {};
  syncEnabledLines(state, ['momo:min', 'momo:mine'], ['momo:min', 'momo:median', 'momo:mine']);
  assert.deepEqual([...state.on].sort(), ['momo:min', 'momo:mine']);
});

test('頁面開著時新增第一筆手動比價：手動比價開關預設打開', () => {
  const state = {};
  syncEnabledLines(state, ['shopee:min'], ['shopee:min', 'shopee:median']);
  syncEnabledLines(state, ['shopee:min', 'shopee:manual'], ['shopee:min', 'shopee:median', 'shopee:manual']);
  assert.equal(state.on.has('shopee:manual'), true);
});

test('使用者自己關掉的線，重畫後維持關著', () => {
  const state = {};
  syncEnabledLines(state, ['shopee:min', 'shopee:manual'], ['shopee:min', 'shopee:manual']);
  state.on.delete('shopee:manual');
  state.on.delete('shopee:min');
  syncEnabledLines(state, ['shopee:min', 'shopee:manual'], ['shopee:min', 'shopee:manual']);
  assert.equal(state.on.has('shopee:manual'), false);
  assert.equal(state.on.has('shopee:min'), false);
});

test('中位數線打開過再重畫，不會被關掉', () => {
  const state = {};
  syncEnabledLines(state, ['momo:min'], ['momo:min', 'momo:median']);
  state.on.add('momo:median');
  syncEnabledLines(state, ['momo:min'], ['momo:min', 'momo:median']);
  assert.equal(state.on.has('momo:median'), true);
});

test('選單：操作紀錄和資料庫合併成「系統」，資料庫頁籤只給管理員', async () => {
  const {readFile} = await import('node:fs/promises');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const nav = html.slice(html.indexOf('class="nav-groups"'), html.indexOf('</aside>'));
  assert.match(nav, /href="#audit" data-title="系統" data-pages="audit database"/);
  assert.doesNotMatch(nav, /href="#database"/);
  assert.doesNotMatch(nav, />操作紀錄</);
  // 頁籤照 CY Web：role=tab 的按鈕，選到的有 active。
  const tabs = html.match(/<div class="op-tabs page-tabs" role="tablist"[^]*?<\/div>/g);
  assert.equal(tabs.length, 2);
  for (const t of tabs) assert.match(t, /<button type="button" role="tab" data-tab-href="#database" data-admin-only hidden/);
  assert.match(tabs[0], /data-tab-href="#audit" class="active" aria-selected="true"/);
  assert.match(tabs[1], /data-tab-href="#database" data-admin-only hidden class="active" aria-selected="true"/);
});

test('右上角使用者：和 CY Web 一樣，名字下面有權限', async () => {
  const {readFile} = await import('node:fs/promises');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<span class="account-name"><strong data-user-name><\/strong><span class="account-role" data-user-role><\/span><\/span>/);
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /SUPER_ADMIN: '超級管理員', ADMIN: '管理員', USER: '一般使用者'/);
});

test('手機操作紀錄：和垃圾桶一樣改成卡片，不左右捲動（V1.10.4）', async () => {
  const {readFile} = await import('node:fs/promises');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /<table class="data-table wide audit-table">/);
  for (const c of ['audit-time', 'audit-actor', 'audit-action', 'audit-detail']) assert.match(app, new RegExp(`<td class="${c}">`));
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  const block = css.slice(css.indexOf('/* 手機操作紀錄'), css.indexOf('/* 系統頁籤'));
  assert.match(block, /@media \(max-width: 680px\)/);
  assert.match(block, /\.data-table\.wide\.audit-table \{ min-width: 0; \}/);
  assert.match(block, /\.audit-table thead \{ display: none; \}/);
  assert.match(block, /\.audit-table tbody tr \{ display: grid;/);
  assert.match(block, /overflow-wrap: anywhere/);
});
