// V1.12.0（使用者 2026-12-13）：自家賣場不列入候選也不比價；同規格不到 3 筆時，其他包裝換算後一起算中位數並標「含換算」。
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {comparePlatform, contentOf, conversionLabel, conversionOf} from '../public/compare.js';
import {createTestEnv} from './support/env.js';
import {installFakeFetcher} from './support/fake-fetcher.js';

const ORIGIN = 'https://pricedesk.test';
const swab = {name: '中衛酒精棉片(200入)', model: '', attributes: {入數: '200片', 品牌: '中衛'}, packageQuantity: 1, packageUnit: '盒'};

test('換算：多盒組除以盒數、不同片數換成我們的片數，標示原規格與換算價', () => {
  assert.deepEqual(contentOf(swab), {quantity: 200, unit: '入', label: '片'});
  const twoBoxes = conversionOf(swab, {price: 180, quantity: 2, unit: '盒'});
  assert.equal(twoBoxes.price, 90);
  assert.equal(conversionLabel(swab, twoBoxes, 180), '2 盒×200 片 $180 → 每盒 $90');
  const hundred = conversionOf(swab, {price: 59, quantity: 100, unit: '片'});
  assert.equal(hundred.price, 118);
  assert.equal(conversionLabel(swab, hundred, 59), '100 片 $59 → 每盒 $118');
  // 盒數與每盒片數由人或 Grok 填：5 盒、每盒 100 片 $250 → 200 片 $100
  assert.equal(conversionOf(swab, {price: 250, quantity: 5, unit: '盒', boxCount: 5, contentQuantity: 100}).price, 100);
  assert.equal(conversionOf(swab, {price: 250, quantity: 1, unit: '箱'}), null);           // 不知道一箱幾盒：不換算
  assert.equal(conversionOf(swab, {price: null, quantity: 2, unit: '盒'}), null);
  // 沒有「入數」的商品：只能依包裝單位換算
  const tape = {model: '1530-0', attributes: {}, packageQuantity: 12, packageUnit: '入'};
  assert.equal(conversionOf(tape, {price: 140, quantity: 6, unit: '入'}).price, 280);
  assert.equal(conversionOf(tape, {price: 140, quantity: 1, unit: '盒'}), null);
});

test('中位數：同規格滿 3 筆只比同規格；不到 3 筆才加入換算價並記筆數', () => {
  const today = '2026-12-13';
  const enough = comparePlatform({mine: 130, prices: [98, 99, 131], converted: [63, 90], manual: [], today});
  assert.deepEqual([enough.count, enough.convertedCount, enough.median], [3, 0, 99]);
  const few = comparePlatform({mine: 130, prices: [99], converted: [90, 118], manual: [], today});
  assert.deepEqual([few.count, few.convertedCount, few.median, few.min, few.warn], [3, 2, 99, 90, true]);
  // 30 天內的手動比價也算同規格
  const manual = [{platform: 'coupang', price: 100, checkedAt: '2026-12-10'}, {platform: 'coupang', price: 101, checkedAt: '2026-12-11'}];
  assert.equal(comparePlatform({mine: 130, prices: [99], converted: [90], manual, today}).convertedCount, 0);
  const none = comparePlatform({mine: 130, prices: [], converted: [90], manual: [], today});
  assert.deepEqual([none.count, none.convertedCount, none.median], [1, 1, 90]);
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
const LISTINGS = [['中衛酒精棉片 200片', 99, 'A店'], ['中衛酒精棉片 200片', 130, ' 自家 藥局 '], ['中衛酒精棉片 2盒 200片', 180, 'B店'], ['中衛酒精棉片 100片', 59, 'C店']];

test('自家賣場：名單上的賣場不列入候選；換算價進中位數；標成自家賣場的那筆也拿掉，可以改回', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  // 版本更新時已放進酷澎的志遠醫療器材行，並留下操作紀錄
  assert.deepEqual((await (await a.call('GET', '/api/own-stores')).json()).stores.map(s => [s.source, s.name]), [['coupang', '志遠醫療器材行']]);
  assert.equal((await a.call('POST', '/api/own-stores', {source: 'shopee', name: '自家藥局'})).status, 201);
  assert.equal((await a.call('POST', '/api/own-stores', {source: 'shopee', name: '自家 藥局'})).status, 409);   // 忽略空白：已在名單裡
  assert.equal((await a.call('POST', '/api/own-stores', {source: 'pchome', name: 'x'})).status, 400);

  const id = (await (await a.call('POST', '/api/tracked', {...swab, cywebItemNo: 'A00194', keyword: '中衛 酒精棉片 200片'})).json()).product.id;
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? {status: 'ok', raw_count: 0, checked_at: '2026-12-13T02:00:00+00:00', results: []} : feebee(...LISTINGS);
  assert.equal((await a.call('POST', `/api/tracked/${id}/run`)).status, 200);
  let detail = await (await a.call('GET', `/api/tracked/${id}`)).json();
  assert.deepEqual(detail.candidates.map(c => c.seller).sort(), ['A店', 'B店', 'C店']);      // 自家藥局那筆不列入

  const judge = body => a.call('PUT', `/api/tracked/${id}/judgments`, {source: 'shopee', ...body});
  assert.equal((await judge({listingKey: 'https://feebee.com.tw/p/0', verdict: 'same'})).status, 200);
  assert.equal((await judge({listingKey: 'https://feebee.com.tw/p/2', verdict: 'other_package', packageQuantity: 2, packageUnit: '盒'})).status, 200);
  assert.equal((await judge({listingKey: 'https://feebee.com.tw/p/3', verdict: 'other_package', packageQuantity: 100, packageUnit: '片', boxCount: 1, contentQuantity: 100})).status, 200);
  assert.equal((await judge({listingKey: 'https://feebee.com.tw/p/3', verdict: 'other_package', packageQuantity: 100, packageUnit: '片', boxCount: -1})).status, 400);

  detail = await (await a.call('GET', `/api/tracked/${id}`)).json();
  const shopee = detail.platforms.shopee;
  assert.deepEqual([shopee.count, shopee.convertedCount, shopee.median, shopee.min, shopee.warn], [3, 2, 99, 90, true]);
  assert.deepEqual(detail.candidates.filter(c => c.conversion).map(c => c.conversion.label).sort(), ['100 片 $59 → 每盒 $118', '2 盒×200 片 $180 → 每盒 $90']);
  const listed = (await (await a.call('GET', '/api/tracked')).json()).products[0];
  assert.equal(listed.platforms.shopee.convertedCount, 2);

  // 酷澎經飛比看不出賣場名稱時，由人把那一筆標成自家賣場：從候選拿掉，下次查價也不列入
  assert.equal((await judge({listingKey: 'https://feebee.com.tw/p/0', verdict: 'own'})).status, 200);
  detail = await (await a.call('GET', `/api/tracked/${id}`)).json();
  assert.equal(detail.candidates.some(c => c.listingKey === 'https://feebee.com.tw/p/0'), false);
  assert.deepEqual(detail.ownListings.map(o => o.title), ['中衛酒精棉片 200片']);
  assert.deepEqual([detail.platforms.shopee.count, detail.platforms.shopee.convertedCount], [2, 2]);
  a.sql.prepare('UPDATE upstream_state SET last_request_at=0, blocked_until=0').run();
  a.sql.exec('DELETE FROM search_cache');
  await a.call('POST', `/api/tracked/${id}/run`);
  detail = await (await a.call('GET', `/api/tracked/${id}`)).json();
  assert.deepEqual(detail.candidates.map(c => c.seller).sort(), ['B店', 'C店']);
  assert.equal(detail.candidates.find(c => c.seller === 'C店').parsed.contentQuantity, 100);    // 盒數與片數跟著判斷保留

  // 改回：只刪標記，下次查價再出現
  assert.equal((await a.call('DELETE', `/api/tracked/${id}/judgments?source=shopee&listingKey=${encodeURIComponent('https://feebee.com.tw/p/0')}`)).status, 200);
  assert.equal((await (await a.call('GET', `/api/tracked/${id}`)).json()).ownListings.length, 0);

  // 移出名單後，下次查價會再列入
  assert.equal((await a.call('DELETE', `/api/own-stores?source=shopee&name=${encodeURIComponent('自家藥局')}`)).status, 200);
  assert.equal((await a.call('DELETE', `/api/own-stores?source=shopee&name=${encodeURIComponent('自家藥局')}`)).status, 404);
  const actions = a.sql.prepare("SELECT action FROM audit_log WHERE action LIKE 'own_store.%' OR (action LIKE 'judgment.%' AND after_json LIKE '%own%') OR (action='judgment.delete' AND before_json LIKE '%own%') ORDER BY id").all().map(r => r.action);
  assert.deepEqual(actions, ['own_store.create', 'own_store.create', 'judgment.update', 'judgment.delete', 'own_store.delete']);
  const entries = (await (await a.call('GET', '/api/audit?limit=200')).json()).entries;
  assert(entries.some(e => e.detail === '蝦皮 · 加入自家賣場：自家藥局'));
  assert(entries.some(e => e.detail.includes('自家賣場 · 中衛酒精棉片 200片')));
});

test('加入自家賣場時，目前候選裡那個賣場的商品馬上拿掉', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  const id = (await (await a.call('POST', '/api/tracked', {...swab, cywebItemNo: 'A00194', keyword: '中衛 酒精棉片 200片'})).json()).product.id;
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? {status: 'ok', raw_count: 0, checked_at: '2026-12-13T02:00:00+00:00', results: []} : feebee(...LISTINGS);
  await a.call('POST', `/api/tracked/${id}/run`);
  assert.equal((await (await a.call('GET', `/api/tracked/${id}`)).json()).candidates.length, 4);
  const added = await (await a.call('POST', '/api/own-stores', {source: 'shopee', name: '自家藥局'})).json();
  assert.equal(added.removedCandidates, 1);
  assert.equal((await (await a.call('GET', `/api/tracked/${id}`)).json()).candidates.length, 3);
});
