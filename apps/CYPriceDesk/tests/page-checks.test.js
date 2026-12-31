// V1.13.0（使用者 2026-12-14：「蝦皮頁面就是真正的真實數據」「飛比是撈資料可能會有時間差」）：頁面核對價。
// 人在商品頁看到的現價，核對日起 30 天內取代查價結果的價格；頁面上已沒有的選項不計入。
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {dayOf, listingId, variantPrices, withPageChecks} from '../public/compare.js';
import {toListings} from '../public/catalog-core.js';
import {createTestEnv} from './support/env.js';
import {installFakeFetcher} from './support/fake-fetcher.js';

const ORIGIN = 'https://pricedesk.test';
const swab = {name: '中衛酒精棉片(200入)', model: '', attributes: {入數: '200片', 品牌: '中衛'}, packageQuantity: 1, packageUnit: '盒'};
const daysAgo = n => dayOf(new Date(Date.now() - n * 86400000).toISOString());

test('withPageChecks：30 天內用頁面價、頁面上沒有的不計入、過期不影響；頁面價不會被當成規格價', () => {
  const today = '2026-12-14';
  const rows = [{source: 'shopee', key: 'a', price: 59}, {source: 'shopee', key: 'b', price: 99}, {source: 'shopee', key: 'c', price: 126}, {source: 'shopee', key: 'd', price: 145}];
  const checks = new Map([
    [listingId('shopee', 'a'), {available: true, price: 149, checkedOn: '2026-12-14'}],
    [listingId('shopee', 'c'), {available: false, price: null, checkedOn: '2026-11-14'}],     // 剛好 30 天：還算
    [listingId('shopee', 'd'), {available: true, price: 108, checkedOn: '2026-11-13'}]        // 31 天：過期，用查價結果
  ]);
  assert.deepEqual(withPageChecks(rows, checks, today).map(r => [r.key, r.price, Boolean(r.pageChecked)]), [['a', 149, true], ['b', 99, false], ['d', 145, false]]);
  // 頁面價就算比中位數低很多，也是人在頁面上看到的，不標「可能是規格價」
  const low = [{source: 'shopee', key: 'x', price: 30, pageChecked: true}, {source: 'shopee', key: 'y', price: 100}, {source: 'shopee', key: 'z', price: 110}];
  assert.equal(variantPrices(low).size, 0);
  assert.equal(variantPrices(low.map(({pageChecked, ...r}) => r)).size, 1);
});

async function setup() {
  const shared = createTestEnv();
  const cookie = shared.identity.cookieFor('0001');
  const fetcher = installFakeFetcher();
  const call = (method, path, json) => worker.fetch(new Request(ORIGIN + path, {
    method, redirect: 'manual', headers: {cookie, ...(json ? {'content-type': 'application/json'} : {})}, body: json ? JSON.stringify(json) : undefined
  }), shared.env);
  shared.cyweb.set('A00194', {name: '中衛酒精棉片', spec: '200片', unit: '盒', prices: {1: 130}});
  return {...shared, fetcher, call, sql: shared.env.DB.sqlite};
}
const feebee = (...items) => ({status: 'ok', checked_at: '2026-12-13T02:00:00+00:00', source_url: 'https://feebee.com.tw/s/x/',
  markets: {shopee: {status: 'ok', results: items.map(([title, price, seller], i) => ({title, price, url: 'https://feebee.com.tw/p/' + i, merchant: '蝦皮購物', seller}))}, coupang: {status: 'ok', results: []}}});
const LISTINGS = [['中衛酒精棉片 200片', 99, 'A店'], ['中衛酒精棉片 200片 多規格', 145, '為你好'], ['中衛酒精棉片 2盒', 126, 'B店'], ['中衛酒精棉片 3盒', 189, 'B店'], ['中衛酒精棉片 4盒', 260, 'B店']];
const listings = toListings('shopee', feebee(...LISTINGS).markets.shopee.results);
const key = i => listings[i]?.key ?? 'fb:nope';

test('頁面核對價：取代飛比的舊價格算進中位數與換算，頁面上沒有的選項不計入，可以取消，有操作紀錄', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  const id = (await (await a.call('POST', '/api/tracked', {...swab, cywebItemNo: 'A00194', keyword: '中衛 酒精棉片 200片'})).json()).product.id;
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? {status: 'ok', raw_count: 0, checked_at: '2026-12-13T02:00:00+00:00', results: []} : feebee(...LISTINGS);
  assert.equal((await a.call('POST', `/api/tracked/${id}/run`)).status, 200);
  const judge = body => a.call('PUT', `/api/tracked/${id}/judgments`, {source: 'shopee', ...body});
  for (const i of [0, 1]) assert.equal((await judge({listingKey: key(i), verdict: 'same'})).status, 200);
  for (const [i, boxes] of [[2, 2], [3, 3], [4, 4]]) assert.equal((await judge({listingKey: key(i), verdict: 'other_package', packageQuantity: boxes, packageUnit: '盒'})).status, 200);
  const detail = async () => (await a.call('GET', `/api/tracked/${id}`)).json();
  const shopee = async () => { const p = (await detail()).platforms.shopee; return [p.count, p.convertedCount, p.median]; };
  // 飛比的價格：同規格 99、145，換算 63、63、65
  assert.deepEqual(await shopee(), [5, 3, 65]);

  const runId = (await detail()).candidates[0].runId;
  const check = body => a.call('PUT', `/api/tracked/${id}/page-checks`, {source: 'shopee', runId, ...body});
  assert.equal((await check({listingKey: key(1), price: 108, note: '選 200 片'})).status, 200);
  assert.equal((await check({listingKey: key(2), price: 180})).status, 200);
  assert.equal((await check({listingKey: key(3), price: 250, checkedOn: daysAgo(30)})).status, 200);
  assert.equal((await check({listingKey: key(4), available: false})).status, 200);
  // 同規格 99、108，換算 90、83.33；4 盒組頁面上沒有了，不計入
  assert.deepEqual(await shopee(), [4, 2, 94.5]);
  const list = (await (await a.call('GET', '/api/tracked')).json()).products[0].platforms.shopee;
  assert.deepEqual([list.count, list.convertedCount, list.median], [4, 2, 94.5]);
  const shown = await detail();
  const byKey = k => shown.candidates.find(c => c.listingKey === k);
  assert.deepEqual([byKey(key(1)).price, byKey(key(1)).pageCheck.price, byKey(key(1)).pageCheck.counted, byKey(key(1)).pageCheck.searchPrice, byKey(key(1)).pageCheck.note], [145, 108, true, 145, '選 200 片']);
  assert.equal(byKey(key(2)).conversion.label, '2 盒×200 片 $180 → 每盒 $90');
  assert.equal(byKey(key(4)).conversion, undefined);
  assert.equal(byKey(key(4)).pageCheck.available, false);

  // 擋下：沒填價格、日期晚於今天或超過 30 天、找不到候選、不支援的來源、候選已更新
  assert.equal((await check({listingKey: key(0)})).status, 400);
  assert.equal((await check({listingKey: key(0), price: 0})).status, 400);
  assert.equal((await check({listingKey: key(0), price: 100, checkedOn: daysAgo(-1)})).status, 400);
  assert.equal((await check({listingKey: key(0), price: 100, checkedOn: daysAgo(31)})).status, 400);
  assert.equal((await check({listingKey: key(0), price: 100, checkedOn: '2026-13-40'})).status, 400);
  assert.equal((await check({listingKey: key(9), price: 100})).status, 404);
  assert.equal((await check({listingKey: key(0), price: 100, source: 'pchome'})).status, 400);
  assert.equal((await check({listingKey: key(0), price: 100, runId: 'old'})).status, 409);

  // 超過 30 天就不算，回到查價結果（4 盒組 $65 又計入）
  a.sql.prepare('UPDATE page_price_checks SET checked_on=? WHERE listing_key=?').run(daysAgo(31), key(4));
  assert.deepEqual(await shopee(), [5, 3, 90]);
  assert.equal((await detail()).candidates.find(c => c.listingKey === key(4)).pageCheck.counted, false);

  // 取消頁面價：回到飛比的 145
  assert.equal((await a.call('DELETE', `/api/tracked/${id}/page-checks?source=shopee&listingKey=${encodeURIComponent(key(1))}`)).status, 200);
  assert.equal((await a.call('DELETE', `/api/tracked/${id}/page-checks?source=shopee&listingKey=${encodeURIComponent(key(1))}`)).status, 404);
  assert.equal((await detail()).candidates.find(c => c.listingKey === key(1)).pageCheck, null);

  const actions = a.sql.prepare("SELECT action FROM audit_log WHERE action LIKE 'page_check.%' ORDER BY id").all().map(r => r.action);
  assert.deepEqual(actions, ['page_check.set', 'page_check.set', 'page_check.set', 'page_check.set', 'page_check.delete']);
  const entries = (await (await a.call('GET', '/api/audit?limit=200')).json()).entries;
  assert(entries.some(e => e.detail.includes('頁面核對價 108') && e.detail.includes('查價結果 145')), entries.map(e => e.detail).join('\n'));
  assert(entries.some(e => e.detail.includes('頁面上已沒有這個選項')));

  // 商品永久刪除時一起刪掉
  assert.equal((await a.call('DELETE', `/api/tracked/${id}?revision=${(await detail()).product.revision}`)).status, 200);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM page_price_checks').get().n, 3);   // 在垃圾桶裡還留著，救回來照用
  const admin = a.identity.cookieFor('0002', 'ADMIN');
  assert.equal((await worker.fetch(new Request(`${ORIGIN}/api/trash/${id}`, {method: 'DELETE', headers: {cookie: admin}}), a.env)).status, 200);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM page_price_checks').get().n, 0);
});
