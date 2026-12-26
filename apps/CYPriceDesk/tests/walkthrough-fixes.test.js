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
  const nav = await readFile(new URL('../public/nav.js', import.meta.url), 'utf8');
  assert.match(nav, /key: 'audit', label: '系統', pages: \['audit', 'database'\]/);
  assert.match(nav, /key: 'trash', label: '垃圾桶', pages: \['trash'\], adminOnly: true/);
  assert.doesNotMatch(nav, /key: 'database'|label: '操作紀錄'/);
  // 左邊目錄用 CYID 共用元件，網頁不留自己的一份。
  assert.match(html, /<script type="module" src="\/_cyid\/ui\/side-nav\/v1\.js"><\/script>/);
  assert.match(html, /<cy-side-nav id="nav" app-name="價格觀測室" home-href="#search" accent="petrol">/);
  assert.doesNotMatch(html, /nav-item|class="brand|menu-toggle/);
  // 頁籤照 CY Web：role=tab 的按鈕，選到的有 active。
  const tabs = html.match(/<div class="op-tabs page-tabs" role="tablist"[^]*?<\/div>/g);
  assert.equal(tabs.length, 2);
  for (const t of tabs) assert.match(t, /<button type="button" role="tab" data-tab-href="#database" data-admin-only hidden/);
  assert.match(tabs[0], /data-tab-href="#audit" class="active" aria-selected="true"/);
  assert.match(tabs[1], /data-tab-href="#database" data-admin-only hidden class="active" aria-selected="true"/);
});

test('右上角帳號選單：改用 CYID 共用元件，沒有自己的一份', async () => {
  const {readFile} = await import('node:fs/promises');
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /<script type="module" src="\/_cyid\/ui\/account-menu\/v1\.js"><\/script>/);
  assert.match(html, /<cy-account-menu class="topbar-end" id="account" compact="auto">/);
  assert.match(html, /<button type="button" id="account-fallback-logout">登出<\/button>/);
  assert.match(html, /<form id="logout-form" action="\/api\/auth\/logout" method="post" hidden><\/form>/);
  assert.doesNotMatch(html, /account-trigger|account-popover|data-user-avatar|data-user-role/);
  assert.doesNotMatch(html, /workers\.dev/);
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /SUPER_ADMIN: '超級管理員', ADMIN: '管理員', USER: '一般使用者'/);
  assert.match(app, /\$\('account'\)\.setAttribute\('display-name', name\)/);
  assert.match(app, /\$\('account'\)\.setAttribute\('role', role\)/);
  const shell = await readFile(new URL('../public/shell.js', import.meta.url), 'utf8');
  assert.match(shell, /addEventListener\('cy-account-logout', logout\)/);
  assert.match(shell, /setAttribute\('signing-out', ''\)/);
  assert.match(shell, /\$\('logout-form'\)\.submit\(\)/);
  assert.doesNotMatch(shell, /account-popover|account-trigger|setMenu/);
  const css = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /\.account-|\.avatar|--gold|--copper/);   // 顏色鎖在元件內，頁面不再有自己的一份
  const template = await readFile(new URL('../wrangler.template.jsonc', import.meta.url), 'utf8');
  assert.match(template, /"\/_cyid\/\*"/);   // 這條路由要先進 Worker，不能被靜態資產搶走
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

test('緊密表格：操作直接在列上、手機同一張表不用大卡片、沒有英文代碼與多餘說明', async () => {
  const {readFile} = await import('node:fs/promises');
  const read = f => readFile(new URL('../public/' + f, import.meta.url), 'utf8');
  const [html, tracked, pending, app, css] = await Promise.all(['index.html', 'tracked.js', 'pending.js', 'app.js', 'styles.css'].map(read));
  assert.match(tracked, /<button type="button" class="icon-btn danger" data-delete-tracked/);
  assert.doesNotMatch(tracked, /<summary aria-label="更多操作"|mobile-detail/);
  assert.match(css, /\.data-table :is\(th, td\) \+ :is\(th, td\) \{ border-left/);
  assert.doesNotMatch(css, /\.(tracked|pending)-table thead \{ display: none/);
  assert.doesNotMatch(html + pending, /程式判斷不出|class="footnote"/);
  // 每一種寫進操作紀錄的動作都有中文名稱。
  const {readdir} = await import('node:fs/promises');
  const src = new URL('../src/', import.meta.url), used = new Set();
  for (const name of await readdir(src)) if (name.endsWith('.js')) for (const [, a] of (await readFile(new URL(name, src), 'utf8')).matchAll(/'((?:own_store|tracked|manual|judgment|classification|candidate|price|page_check|settings|retention|listing)\.[a-z_]+)'/g)) used.add(a);
  assert(used.size > 10);
  for (const action of used) assert(app.includes(`'${action}'`), `no label for ${action}`);
});
