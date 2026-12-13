// 價格觀測室待改清單第 5、11、17、19、23、26 項（V1.9.0，Simon 2026-12-13）。
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {runRetention} from '../src/retention.js';
import {listingKeyOf, matchesSearched, searchedModels} from '../public/catalog-core.js';
import {buildChart, comparePlatform, countedPrices, listingId, variantPrices} from '../public/compare.js';
import {createTestEnv} from './support/env.js';
import {installFakeFetcher} from './support/fake-fetcher.js';

const ORIGIN = 'https://pricedesk.test';
const DAY = 24 * 3600 * 1000;
const product = {name: '3M 紙膠帶 半吋 12入', model: '1530-0', attributes: {尺寸: '0.5吋'}, packageQuantity: 12, packageUnit: '入', keyword: '3M 1530-0',
  myPrices: {shopee: 320, momo: 300, coupang: ''}, myUrls: {}};
const SHOPEE = 'https://feebee.com.tw/redirect/?url=https%3A%2F%2Fshopee.tw%2F3M-1530-0-i.12345.67890%3Fsp_atk%3Dabc';
const COUPANG = 'https://feebee.com.tw/redirect/?url=https%3A%2F%2Fwww.tw.coupang.com%2Fproducts%2F998877%3FitemId%3D4455%26vendorItemId%3D1';

test('第 5 項：標題有搜尋型號的排前面，沒有的收進其他結果', () => {
  assert.deepEqual(searchedModels('3M 1530-0'), ['15300']);
  assert.equal(matchesSearched(['15300'], '3M 1530-0 通氣膠帶'), true);
  assert.equal(matchesSearched(['15300'], '3M 15300 通氣膠帶'), true);      // 連字號不影響
  assert.equal(matchesSearched(['15300'], '3M 1530-1 通氣膠帶'), false);
  assert.equal(matchesSearched(searchedModels('紙膠帶'), '任何標題'), true);  // 沒有型號就全部算符合
});

test('第 11 項：蝦皮、酷澎用商品編號當代號，其他網址不變', () => {
  assert.equal(listingKeyOf('shopee', SHOPEE), 'shopee:12345.67890');
  assert.equal(listingKeyOf('shopee', 'https://shopee.tw/product/12345/67890'), 'shopee:12345.67890');
  assert.equal(listingKeyOf('coupang', COUPANG), 'coupang:998877:4455');
  assert.equal(listingKeyOf('shopee', 'https://feebee.com.tw/redirect/?url=nothing'), 'https://feebee.com.tw/redirect/?url=nothing');
  assert.equal(listingKeyOf('momo', 'A1'), 'A1');
});

test('第 19 項：比同規格中位數低 30% 以上的是可能規格價，不計入最低；確認後計入，價格變了要再確認', () => {
  const rows = [{source: 'momo', key: 'A', price: 259}, {source: 'momo', key: 'B', price: 270}, {source: 'shopee', key: 'C', price: 120}];
  assert.deepEqual([...variantPrices(rows)], [listingId('shopee', 'C')]);
  assert.deepEqual(countedPrices(rows).pricesBy, {momo: [259, 270]});
  const confirmed = new Map([[listingId('shopee', 'C'), 120]]);
  assert.deepEqual(countedPrices(rows, confirmed).pricesBy, {momo: [259, 270], shopee: [120]});
  assert.equal(variantPrices(rows, new Map([[listingId('shopee', 'C'), 130]])).size, 1);
  assert.equal(variantPrices([{source: 'momo', key: 'A', price: 10}]).size, 0);   // 只有一筆無從比較
});

test('第 23 項：最低價來自手動比價時帶出日期；走勢圖不畫規格價，保留每日摘要', () => {
  const manual = [{platform: 'momo', checkedAt: '2026-11-10', price: 240}];
  assert.equal(comparePlatform({mine: 300, prices: [259], manual, today: '2026-11-17'}).manualDay, '2026-11-10');
  assert.equal(comparePlatform({mine: 300, prices: [230], manual, today: '2026-11-17'}).manualDay, null);
  const at = '2026-11-01T02:00:00.000Z';
  const chart = buildChart({
    observations: [
      {runId: 'r1', source: 'momo', key: 'A', at, price: 259}, {runId: 'r1', source: 'momo', key: 'B', at, price: 270},
      {runId: 'r1', source: 'momo', key: 'C', at, price: 100},
      {runId: 'old', source: 'momo', key: 'A', at: '2025-01-01T02:00:00.000Z', price: 200, median: 210}
    ],
    changes: [], manual: []
  });
  assert.deepEqual(chart.platforms.momo.min, [{day: '2025-01-01', value: 200}, {day: '2026-11-01', value: 259}]);
  assert.deepEqual(chart.platforms.momo.median, [{day: '2025-01-01', value: 210}, {day: '2026-11-01', value: 264.5}]);
});

async function setup(t, momoTitles = [['3M 1530-0 通氣膠帶 半吋 12入', 'A1', 259], ['3M 1530-0 通氣膠帶 半吋 12入 盒', 'A2', 270], ['3M 1530-0 通氣膠帶 半吋 12入 單捲', 'A3', 120]]) {
  const shared = createTestEnv();
  const fetcher = installFakeFetcher();
  t.after(fetcher.restore);
  fetcher.respond = ({path}) => path === '/v1/momo'
    ? {status: 'ok', raw_count: momoTitles.length, results: momoTitles.map(([title, code, price]) => ({title, code, price, relevance: 1, match_label: '型號相關', url: 'https://www.momoshop.com.tw/product/' + code}))}
    : {status: 'ok', markets: {shopee: {status: 'ok', results: [{title: '3M 1530-0 通氣膠帶 半吋 12入', price: 262, url: SHOPEE}]}, coupang: {status: 'ok', results: []}}};
  const cookies = {user: shared.identity.cookieFor('0001'), admin: shared.identity.cookieFor('0002', 'ADMIN')};
  const call = async (who, method, path, body) => {
    const response = await worker.fetch(new Request(ORIGIN + path, {method, redirect: 'manual',
      headers: {cookie: cookies[who], ...(body ? {'content-type': 'application/json'} : {})}, body: body ? JSON.stringify(body) : undefined}), shared.env);
    return {status: response.status, data: await response.json().catch(() => null)};
  };
  const sql = shared.env.DB.sqlite;
  const run = async id => {
    sql.exec('DELETE FROM search_cache; UPDATE upstream_state SET last_request_at=0, blocked_until=0');
    assert.equal((await call('user', 'POST', `/api/tracked/${id}/run`)).status, 200);
  };
  return {...shared, call, sql, run};
}

test('第 19 項 API：規格價不計入清單最低；確認後計入並記操作紀錄，取消確認恢復', async t => {
  const a = await setup(t);
  const {product: p} = (await a.call('user', 'POST', '/api/tracked', product)).data;
  await a.run(p.id);
  // 蝦皮存的是商品編號，不是飛比轉址網址
  assert.equal(a.sql.prepare("SELECT listing_key FROM latest_candidates WHERE source='shopee'").get().listing_key, 'shopee:12345.67890');
  const momoMin = async () => (await a.call('user', 'GET', '/api/tracked')).data.products[0].platforms.momo.min;
  assert.equal(await momoMin(), 259);
  let detail = (await a.call('user', 'GET', `/api/tracked/${p.id}`)).data;
  const low = detail.candidates.find(c => c.listingKey === 'A3');
  assert.deepEqual([low.variantPrice, low.priceConfirmed], [true, false]);
  assert.equal((await a.call('user', 'PUT', `/api/tracked/${p.id}/variant-prices`, {source: 'momo', listingKey: 'A3', runId: 'stale'})).status, 409);
  assert.equal((await a.call('user', 'PUT', `/api/tracked/${p.id}/variant-prices`, {source: 'momo', listingKey: 'A3', runId: low.runId})).status, 200);
  assert.equal(await momoMin(), 120);
  detail = (await a.call('user', 'GET', `/api/tracked/${p.id}`)).data;
  assert.deepEqual(['variantPrice', 'priceConfirmed'].map(k => detail.candidates.find(c => c.listingKey === 'A3')[k]), [false, true]);
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='price.confirm'").get().n, 1);
  assert.equal((await a.call('user', 'DELETE', `/api/tracked/${p.id}/variant-prices?source=momo&listingKey=A3`)).status, 200);
  assert.equal(await momoMin(), 259);
  assert.equal((await a.call('user', 'DELETE', `/api/tracked/${p.id}/variant-prices?source=momo&listingKey=A3`)).status, 404);
});

test('第 26 項：只有管理員能標記測試商品；測試商品不進待確認，垃圾桶可一次永久刪除', async t => {
  const a = await setup(t, [['3M 1530-0 通氣膠帶 12入', 'P1', 259]]);   // 規格不明 → 待確認
  assert.equal((await a.call('user', 'POST', '/api/tracked', {...product, isTest: true})).status, 403);
  const test1 = (await a.call('admin', 'POST', '/api/tracked', {...product, isTest: true})).data.product;
  const real = (await a.call('user', 'POST', '/api/tracked', {...product, name: '正式商品'})).data.product;
  assert.equal(test1.isTest, true);
  await a.run(test1.id); await a.run(real.id);
  const pending = (await a.call('user', 'GET', '/api/pending')).data;
  assert(!JSON.stringify(pending).includes(test1.id), '測試商品不在待確認');
  assert(JSON.stringify(pending).includes(real.id));
  // 一般使用者改其他欄位不會動到測試標記，但不能改測試標記
  const r1 = (await a.call('user', 'GET', `/api/tracked/${real.id}`)).data.product;
  assert.equal((await a.call('user', 'PUT', `/api/tracked/${real.id}`, {...product, name: '正式商品', isTest: true, revision: r1.revision})).status, 403);
  assert.equal((await a.call('user', 'PUT', `/api/tracked/${real.id}`, {...product, name: '正式商品 改', revision: r1.revision})).status, 200);
  for (const p of [test1, real]) {
    const current = (await a.call('user', 'GET', `/api/tracked/${p.id}`)).data.product;
    assert.equal((await a.call('admin', 'DELETE', `/api/tracked/${p.id}?revision=${current.revision}`)).status, 200);
  }
  const trash = (await a.call('admin', 'GET', '/api/trash')).data.products;
  assert.deepEqual(trash.map(p => [p.id, p.isTest]).sort(), [[test1.id, true], [real.id, false]].sort());
  assert.equal((await a.call('user', 'DELETE', '/api/trash?test=1')).status, 403);
  assert.deepEqual((await a.call('admin', 'DELETE', '/api/trash?test=1')).data, {purged: 1});
  assert.deepEqual((await a.call('admin', 'GET', '/api/trash')).data.products.map(p => p.id), [real.id]);
  const purge = a.sql.prepare("SELECT after_json FROM audit_log WHERE action='tracked.purge'").get();
  assert.equal(JSON.parse(purge.after_json).reason, 'test');
});

test('第 11 項：永久刪除時標記商品的操作紀錄；5 年後才刪，商品還在的、和商品無關的永久保留', async t => {
  const a = await setup(t);
  const gone = (await a.call('user', 'POST', '/api/tracked', product)).data.product;
  const kept = (await a.call('user', 'POST', '/api/tracked', {...product, name: '還在的'})).data.product;
  await a.run(gone.id);
  const low = (await a.call('user', 'GET', `/api/tracked/${gone.id}`)).data.candidates.find(c => c.listingKey === 'A3');
  await a.call('user', 'PUT', `/api/tracked/${gone.id}/variant-prices`, {source: 'momo', listingKey: 'A3', runId: low.runId});
  const now = new Date().toISOString();
  a.sql.prepare("INSERT INTO audit_log (at,actor_employee_id,actor_name,action,entity_id) VALUES (?,'emp-0001','測試員工','auth.login',NULL)").run(now);
  const current = (await a.call('user', 'GET', `/api/tracked/${gone.id}`)).data.product;
  await a.call('user', 'DELETE', `/api/tracked/${gone.id}?revision=${current.revision}`);
  assert.equal((await a.call('admin', 'DELETE', `/api/trash/${gone.id}`)).status, 200);
  const stamped = a.sql.prepare('SELECT action FROM audit_log WHERE product_purged_at IS NOT NULL ORDER BY id').all().map(r => r.action);
  assert(stamped.includes('tracked.create') && stamped.includes('price.confirm') && stamped.includes('tracked.purge'), stamped.join());
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM audit_log WHERE product_purged_at IS NOT NULL AND (entity_id=? OR entity_id IS NULL)').get(kept.id).n, 0);
  const total = a.sql.prepare('SELECT COUNT(*) n FROM audit_log').get().n;
  // 凌晨 3 點（台北）以外不整理；剛刪的不到 5 年不刪
  const at3 = Date.parse(new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10) + 'T19:30:00.000Z');
  assert.equal(await runRetention(a.env, {now: at3 + 6 * 3600e3}), null);
  assert.deepEqual(await runRetention(a.env, {now: at3}), {auditDeleted: 0, pricesSummarized: 0, summaryRows: 0});
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM audit_log').get().n, total);
  // 6 年後：已刪商品的紀錄刪掉，其他保留，整理本身記一筆
  const later = at3 + 6 * 366 * DAY;
  const result = await runRetention(a.env, {now: later});
  assert.equal(result.auditDeleted, stamped.length);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM audit_log WHERE product_purged_at IS NOT NULL').get().n, 0);
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='auth.login'").get().n, 1);
  assert(a.sql.prepare("SELECT COUNT(*) n FROM audit_log WHERE entity_id=?").get(kept.id).n > 0);
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='retention.run'").get().n, 1);
});

test('第 11 項：超過一年的歷史價格每天只留一筆摘要，走勢圖仍畫得出來', async t => {
  const a = await setup(t);
  const p = (await a.call('user', 'POST', '/api/tracked', product)).data.product;
  await a.run(p.id); await a.run(p.id);
  const old = '2025-01-01T03:00:00.000Z';
  a.sql.prepare('UPDATE price_observations SET observed_at=?').run(old);
  const before = a.sql.prepare('SELECT COUNT(*) n FROM price_observations').get().n;
  const at3 = Date.parse('2026-12-13T19:30:00.000Z');
  const result = await runRetention(a.env, {now: at3});
  assert.equal(result.pricesSummarized, before);
  const rows = a.sql.prepare('SELECT source, price, median_price, sample_count FROM price_observations ORDER BY source').all().map(r => ({...r}));
  // momo 規格價 120 不算進摘要
  assert.deepEqual(rows, [{source: 'momo', price: 259, median_price: 264.5, sample_count: 2}, {source: 'shopee', price: 262, median_price: 262, sample_count: 1}]);
  const chart = (await a.call('user', 'GET', `/api/tracked/${p.id}`)).data.chart;
  assert.deepEqual(chart.platforms.momo.min[0], {day: '2025-01-01', value: 259});
  assert.deepEqual(await runRetention(a.env, {now: at3}), {auditDeleted: 0, pricesSummarized: 0, summaryRows: 0});
});

test('第 11 項：資料庫管理頁只給管理員；可改保留期限（有範圍）；整理連結要先確認筆數', async t => {
  const a = await setup(t);
  const p = (await a.call('user', 'POST', '/api/tracked', product)).data.product;
  await a.run(p.id);
  a.sql.prepare("UPDATE latest_candidates SET listing_key=? WHERE source='shopee'").run(SHOPEE);
  a.sql.prepare("UPDATE price_observations SET listing_key=? WHERE source='shopee'").run(SHOPEE);
  assert.equal((await a.call('user', 'GET', '/api/admin/database')).status, 403);
  const info = (await a.call('admin', 'GET', '/api/admin/database')).data;
  assert.equal(info.warnBytes, 1e9);
  assert(info.tables.some(t => t.name === 'audit_log' && t.rows > 0));
  assert(!info.tables.some(t => t.name === 'd1_migrations'));
  assert.deepEqual(info.settings, {auditYearsAfterPurge: 5, priceDetailDays: 365});
  assert.deepEqual(info.rekey, {links: 2, rows: 2});
  assert.equal((await a.call('admin', 'PUT', '/api/admin/settings', {priceDetailDays: 30})).status, 400);
  assert.deepEqual((await a.call('admin', 'PUT', '/api/admin/settings', {auditYearsAfterPurge: 7})).data.settings, {auditYearsAfterPurge: 7, priceDetailDays: 365});
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='settings.update'").get().n, 1);
  assert.equal((await a.call('admin', 'POST', '/api/admin/rekey', {expectedLinks: 5})).status, 409);
  assert.deepEqual((await a.call('admin', 'POST', '/api/admin/rekey', {expectedLinks: 2})).data, {links: 2, rows: 2});
  assert.equal(a.sql.prepare("SELECT listing_key FROM latest_candidates WHERE source='shopee'").get().listing_key, 'shopee:12345.67890');
  assert.deepEqual((await a.call('admin', 'GET', '/api/admin/database')).data.rekey, {links: 0, rows: 0});
  const entries = (await a.call('user', 'GET', '/api/audit')).data.entries;
  assert(entries.some(e => e.action === 'listing.rekey'));
});
