import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {classifyListing} from '../src/grouping.js';
import {inRunWindow, randomRunTime, runScheduled} from '../src/tracking-run.js';
import {createTestEnv} from './support/env.js';
import {installFakeFetcher} from './support/fake-fetcher.js';

const ORIGIN = 'https://pricedesk.test';
const HOUR = 3600 * 1000, DAY = 24 * HOUR;
const tracked = {model: '1530-0', attributes: {尺寸: '0.5吋'}, packageQuantity: 12, packageUnit: '入'};

test('分組：同規格、其他包裝、待確認、無關', () => {
  const cases = [
    ['3M 1530-0 通氣膠帶 半吋 12入', 'same'],
    ['3M 1530-0 通氣膠帶 半吋 6入', 'other'],
    ['3M 1530-0 通氣膠帶 半吋 1盒', 'other'],
    ['3M 1530-0 通氣膠帶 0.5吋／1吋 12入', 'pending'],   // 標題同時出現多個規格
    ['3M 1530-0 通氣膠帶 半吋', 'pending'],               // 解析不出數量
    ['3M 1530-0 通氣膠帶 12入', 'pending'],               // 規格屬性不明
    ['3M 1530-0 通氣膠帶 1吋 12入', 'pending'],           // 規格屬性不同
    ['3M 1530-0 / 1530-1 膠帶 半吋 12入', 'pending'],     // 多個型號
    ['3M 15300 通氣膠帶 半吋 12入', 'unrelated'],         // 型號不同
    ['3M 1530-1 通氣膠帶 半吋 12入', 'unrelated'],
    ['醫療膠帶 半吋 12入', 'pending'],                    // 標題沒寫型號：交給人判斷
    ['3M 1533 通氣膠帶 半吋 12入', 'unrelated']           // 標題寫了別的型號
  ];
  for (const [title, group] of cases) assert.equal(classifyListing(tracked, title).group, group, title);
  assert.equal(classifyListing({...tracked, model: '1530'}, '3M 15301 膠帶 半吋 12入').group, 'unrelated');
  assert.equal(classifyListing({...tracked, model: '1530'}, '3M 1530-0 膠帶 半吋 12入').group, 'same');
  // 清單第 12 項：包裝數量不是型號；沒寫型號的標題待確認，而不是判成無關
  const swab = {model: '3032', attributes: {}, packageQuantity: 200, packageUnit: '片'};
  const noModel = classifyListing(swab, '【CSD 中衛】酒精棉片(200pcs/盒)');
  assert.deepEqual([noModel.group, noModel.reason], ['pending', '標題沒有寫型號，請確認是否同一商品']);
  assert.equal(classifyListing(swab, '中衛 3032 酒精棉片 200片').group, 'same');   // 舊資料的「片」與「入」視為同單位
  assert.equal(classifyListing(swab, '中衛 3036 酒精棉片 200片').group, 'unrelated');
  assert.equal(classifyListing({...swab, model: ''}, '中衛 3032 酒精棉片 200片').reason, '商品未設定型號，請確認是否同一商品');
});

test('人工判斷：覆蓋自動分組，標題變了回到待確認', () => {
  const title = '3M 1530-0 通氣膠帶 半吋 12入';
  const j = (verdict, extra = {}) => ({verdict, titleSnapshot: title, ...extra});
  assert.equal(classifyListing(tracked, title, j('not_same')).group, 'excluded');
  assert.equal(classifyListing(tracked, '3M 1530-0 半吋', j('same', {titleSnapshot: '3M 1530-0 半吋'})).group, 'same');
  const other = classifyListing(tracked, '3M 1530-0 半吋', j('other_package', {titleSnapshot: '3M 1530-0 半吋', packageQuantity: 24, packageUnit: '入'}));
  assert.deepEqual([other.group, other.quantity, other.unit], ['other', 24, '入']);
  const changed = classifyListing(tracked, title + ' 新包裝', j('not_same'));
  assert.equal(changed.group, 'pending');
});

test('排程時間：下次查價在 7–14 天後的 08:00–22:00（臺北）；新增為 0–7 天；窗外不執行', () => {
  const now = Date.parse('2026-11-16T03:00:00Z');
  for (let i = 0; i < 200; i++) {
    const t = randomRunTime(now, 7, 14);
    const taipei = new Date(t + 8 * HOUR);
    assert(t >= now + 6 * DAY && t <= now + 15 * DAY);
    assert(taipei.getUTCHours() >= 8 && taipei.getUTCHours() < 22);
    assert(randomRunTime(now, 0, 7) >= now);
  }
  assert.equal(inRunWindow(Date.parse('2026-11-16T00:00:00Z')), true);   // 08:00
  assert.equal(inRunWindow(Date.parse('2026-11-16T13:59:00Z')), true);   // 21:59
  assert.equal(inRunWindow(Date.parse('2026-11-16T14:00:00Z')), false);  // 22:00
  assert.equal(inRunWindow(Date.parse('2026-11-16T23:59:00Z')), false);  // 07:59
});

async function setup() {
  const shared = createTestEnv();
  const cookie = shared.identity.cookieFor('0001');
  const fetcher = installFakeFetcher();
  const call = (method, path, json) => worker.fetch(new Request(ORIGIN + path, {
    method, redirect: 'manual', headers: {cookie, ...(json ? {'content-type': 'application/json'} : {})}, body: json ? JSON.stringify(json) : undefined
  }), shared.env);
  const sql = shared.env.DB.sqlite;
  const open = () => sql.prepare('UPDATE upstream_state SET last_request_at=0, blocked_until=0').run();
  // The CY Web item behind `product` below: 售價 comes from CY Web (蝦皮 320、momo 300、酷澎未設定).
  shared.cyweb.set('A-100', {name: '3M 1530-0 通氣膠帶', spec: '1530-0', unit: '盒', prices: {1: 320, 2: 300}});
  return {...shared, fetcher, call, sql, open};
}

const momoResults = titles => ({status: 'ok', raw_count: titles.length, checked_at: '2026-11-16T02:00:00+00:00',
  results: titles.map(([title, code, price]) => ({title, code, price, relevance: 1, match_label: '型號相關', url: 'https://www.momoshop.com.tw/product/' + code}))});
const feebeeResults = (...items) => ({status: 'ok', checked_at: '2026-11-16T02:00:00+00:00', source_url: 'https://feebee.com.tw/s/x/',
  markets: {shopee: {status: 'ok', results: items.map(([title, price, seller], i) => ({title, price, url: 'https://feebee.com.tw/p/' + i, merchant: '蝦皮購物', seller}))}, coupang: {status: 'ok', results: []}}});
const product = {name: '3M 紙膠帶 半吋 12入', model: '1530-0', attributes: {尺寸: '0.5吋'}, packageQuantity: 12, packageUnit: '入', cywebItemNo: 'A-100', keyword: '3M 1530-0',
  myUrls: {shopee: 'https://shopee.tw/example'}};
const TITLES = [['3M 1530-0 通氣膠帶 半吋 12入', 'A1', 259], ['3M 1530-0 通氣膠帶 半吋 6入', 'A2', 140], ['3M 1530-0 通氣膠帶 12入', 'A3', 250], ['3M 15301 膠帶 半吋 12入', 'A4', 99], ['3M 1530-0 通氣膠帶 半吋 12入 限量', 'A5', 275]];

test('追蹤商品：建立、修改都寫 audit 且與資料同一個 batch；售價從 CY Web 讀，不能在價格觀測室改；revision 衝突回 409', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  const batches = [];
  const batch = a.env.DB.batch;
  a.env.DB.batch = async list => {batches.push(list.length);return batch(list);};
  assert.equal((await a.call('POST', '/api/tracked', {...product, keyword: ''})).status, 400);
  const created = await (await a.call('POST', '/api/tracked', {...product, myPrices: {shopee: 1, momo: 1, coupang: 1}})).json();
  const id = created.product.id;
  assert.deepEqual(created.product.myPrices, {shopee: 320, momo: 300, coupang: null});   // 送來的售價不算數
  assert.equal(created.product.cywebItemNo, 'A-100');
  assert.equal(created.product.cyweb.status, 'ok');
  assert(created.product.cyweb.syncedAt);
  const soon = created.product.nextRunAt - Date.now();
  assert(soon >= -1000 && soon <= 8 * DAY);
  const edited = await a.call('PUT', `/api/tracked/${id}`, {...product, name: '改名', myPrices: {shopee: 1}, momoKeyword: 'momo 專用', revision: 1});
  assert.equal(edited.status, 200);
  const body = await edited.json();
  assert.equal(body.product.name, '改名');assert.equal(body.product.myPrices.shopee, 320); // 售價不能由編輯改
  assert.equal(body.product.momoKeyword, 'momo 專用');
  assert.equal((await a.call('PUT', `/api/tracked/${id}`, {...product, revision: 1})).status, 409);
  // 手動調價功能已移除（售價只在 CY Web 改）
  assert.equal((await a.call('PUT', `/api/tracked/${id}/price`, {platform: 'coupang', price: 280, revision: 2})).status, 404);
  assert.deepEqual(batches, [2, 2]);   // 建立：商品＋audit；修改：商品＋audit
  assert.deepEqual(a.sql.prepare("SELECT action FROM audit_log WHERE action LIKE 'tracked.%' ORDER BY id").all().map(x => x.action), ['tracked.create', 'tracked.update']);
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM sqlite_master WHERE name='my_price_changes'").get().n, 0);
});

test('CY Web 連動：帶入查詢、品號不存在或讀不到、一個品號只對應一件、改品號重新讀', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  a.cyweb.set('B-200', {name: '3M 1527 透氣膠帶', spec: '1527-1', unit: '盒', active: false, prices: {1: 410, 3: 199.5}});
  const look = async no => (await a.call('GET', '/api/tracked/cyweb/' + encodeURIComponent(no))).json();
  assert.deepEqual(await look('B-200'), {itemNo: 'B-200', status: 'ok', trackedId: null, trackedName: null,
    item: {itemNo: 'B-200', name: '3M 1527 透氣膠帶', spec: '1527-1', unit: '盒', active: false, prices: {shopee: 410, momo: null, coupang: 199.5}, photoId: ''}});
  assert.equal((await look('NOPE')).status, 'not_found');
  assert.equal((await a.call('GET', '/api/tracked/cyweb/' + encodeURIComponent('有 空白'))).status, 400);
  assert.equal((await a.call('POST', '/api/tracked', {...product, cywebItemNo: 'NOPE'})).status, 400);
  assert.equal((await (await a.call('POST', '/api/tracked', {...product, cywebItemNo: 'NOPE'})).json()).error, 'CY Web 找不到這個品號');
  a.cyweb.down = true;
  assert.equal((await look('A-100')).status, 'unavailable');
  assert.equal((await a.call('POST', '/api/tracked', product)).status, 503);
  a.cyweb.down = false;
  // 沒有品號也可以追蹤，但沒有自己的售價
  const plain = (await (await a.call('POST', '/api/tracked', {...product, cywebItemNo: ''})).json()).product;
  assert.deepEqual([plain.myPrices, plain.cyweb.status], [{shopee: null, momo: null, coupang: null}, '']);
  const first = (await (await a.call('POST', '/api/tracked', product)).json()).product;
  assert.deepEqual((await look('A-100')).trackedId, first.id);
  const dup = await a.call('POST', '/api/tracked', {...product, name: '另一件'});
  assert.equal(dup.status, 409);
  assert.match((await dup.json()).error, /已由「3M 紙膠帶 半吋 12入」追蹤/);
  assert.equal((await a.call('PUT', `/api/tracked/${plain.id}`, {...product, revision: plain.revision})).status, 409);
  // 改成停用的品號：重新讀 CY Web，標示停用
  const relinked = await a.call('PUT', `/api/tracked/${plain.id}`, {...product, cywebItemNo: 'B-200', revision: plain.revision});
  assert.equal(relinked.status, 200);
  const moved = (await relinked.json()).product;
  assert.deepEqual([moved.myPrices, moved.cyweb.status], [{shopee: 410, momo: null, coupang: 199.5}, 'inactive']);
});

test('CY Web 連動：列表與明細每次讀最新售價；讀不到時顯示上次讀到的；調價紀錄來自 CY Web，讀不到時用查價快照', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  const id = (await (await a.call('POST', '/api/tracked', product)).json()).product.id;
  const listed = async () => (await (await a.call('GET', '/api/tracked')).json()).products[0];
  a.cyweb.set('A-100', {prices: {1: 330, 2: 300}});
  let p = await listed();
  assert.deepEqual([p.myPrices.shopee, p.cyweb.live], [330, true]);
  assert.equal(a.sql.prepare('SELECT my_price_shopee v FROM tracked_products WHERE id=?').get(id).v, 330);   // 快取更新
  const before = p.cyweb.syncedAt;
  a.cyweb.down = true;
  p = await listed();
  assert.deepEqual([p.myPrices.shopee, p.cyweb.live, p.cyweb.syncedAt], [330, false, before]);
  let d = await (await a.call('GET', `/api/tracked/${id}`)).json();
  assert.equal(d.priceChanges, null);   // 讀不到 CY Web
  assert.equal(d.product.cyweb.live, false);
  a.cyweb.down = false;
  // 每次查價留下當下售價快照
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momoResults(TITLES) : feebeeResults();
  a.open();
  assert.equal((await a.call('POST', `/api/tracked/${id}/run`)).status, 200);
  assert.deepEqual(JSON.parse(a.sql.prepare('SELECT my_prices_json v FROM tracked_runs WHERE product_id=?').get(id).v), {shopee: 330, momo: 300, coupang: null});
  a.cyweb.changes.set('A-100', [
    {platformId: '1', at: '2026-12-01T00:00:00.000Z', before: null, after: 320, actorName: '測試員工'},
    {platformId: '1', at: '2026-12-10T00:00:00.000Z', before: 320, after: 330, actorName: '測試員工'},
    {platformId: '4', at: '2026-12-10T00:00:00.000Z', before: null, after: 99, actorName: '測試員工'}]);   // 露天：不在比較的平台
  d = await (await a.call('GET', `/api/tracked/${id}`)).json();
  assert.deepEqual(d.priceChanges.map(c => [c.platform, c.oldPrice, c.newPrice, c.actorName]), [['shopee', 320, 330, '測試員工'], ['shopee', null, 320, '測試員工']]);
  a.cyweb.down = true;
  d = await (await a.call('GET', `/api/tracked/${id}`)).json();
  assert.equal(d.priceChanges, null);
  assert(JSON.stringify(d.chart).includes('330'));   // 圖表改用查價快照
  // 品號在 CY Web 被刪掉：售價清空，標示找不到
  a.cyweb.down = false;
  a.cyweb.items.delete('A-100');
  p = await listed();
  assert.deepEqual([p.myPrices, p.cyweb.status], [{shopee: null, momo: null, coupang: null}, 'not_found']);
});

test('不比價的平台不查：momo 留空就不查 momo，蝦皮酷澎都不比價就不查飛比；舊候選離開待確認；沒有品號的照常三個都查', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  const paths = [];
  a.fetcher.respond = ({path}) => { paths.push(path); return path === '/v1/momo' ? momoResults(TITLES) : feebeeResults(['3M 1530-0 通氣膠帶 半吋 12入', 240, '甲店']); };
  const id = (await (await a.call('POST', '/api/tracked', product)).json()).product.id;   // A-100：蝦皮 320、momo 300、酷澎未設定
  a.open();
  assert.equal((await a.call('POST', `/api/tracked/${id}/run`)).status, 200);
  assert.deepEqual(paths.sort(), ['/v1/feebee', '/v1/momo']);
  assert(a.sql.prepare("SELECT COUNT(*) n FROM latest_candidates WHERE product_id=? AND source='momo'").get(id).n > 0);
  // momo 改成 0：下次不查 momo，momo 的舊候選也離開待確認
  a.cyweb.set('A-100', {prices: {1: 320, 2: 0}});
  paths.length = 0; a.sql.exec('DELETE FROM search_cache'); a.open();
  const run = await (await a.call('POST', `/api/tracked/${id}/run`)).json();
  assert.deepEqual([run.momoStatus, run.feebeeStatus], ['skipped', 'ok']);
  assert.deepEqual(paths, ['/v1/feebee']);
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM latest_candidates WHERE product_id=? AND source='momo'").get(id).n, 0);
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM latest_candidates WHERE product_id=? AND source='coupang'").get(id).n, 0);
  const next = a.sql.prepare('SELECT next_run_at v FROM tracked_products WHERE id=?').get(id).v;
  assert(next - Date.now() > 6 * DAY);   // 不比價不算查價失敗，不會 1 小時後重試
  // 三個平台都不比價：什麼都不查
  a.cyweb.set('A-100', {prices: {}});
  paths.length = 0; a.sql.exec('DELETE FROM search_cache'); a.open();
  const none = await (await a.call('POST', `/api/tracked/${id}/run`)).json();
  assert.deepEqual([none.momoStatus, none.feebeeStatus, paths.length], ['skipped', 'skipped', 0]);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM latest_candidates WHERE product_id=?').get(id).n, 0);
  // 沒有 CY Web 品號：沒有自己的售價可比，照常三個平台都查
  const plain = (await (await a.call('POST', '/api/tracked', {...product, name: '沒有品號', cywebItemNo: ''})).json()).product.id;
  paths.length = 0; a.sql.exec('DELETE FROM search_cache'); a.open();
  assert.equal((await a.call('POST', `/api/tracked/${plain}/run`)).status, 200);
  assert.deepEqual(paths.sort(), ['/v1/feebee', '/v1/momo']);
});

test('網路價填 0 和留空一樣是「不比價」：售價、比較、快照、調價紀錄都當成沒有售價', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  a.cyweb.set('A-100', {prices: {1: 130, 2: 0, 3: 130}});   // momo 填 0
  const id = (await (await a.call('POST', '/api/tracked', product)).json()).product.id;
  const looked = await (await a.call('GET', '/api/tracked/cyweb/A-100')).json();
  assert.deepEqual(looked.item.prices, {shopee: 130, momo: null, coupang: 130});
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momoResults(TITLES) : feebeeResults();
  a.open();
  assert.equal((await a.call('POST', `/api/tracked/${id}/run`)).status, 200);
  assert.deepEqual(JSON.parse(a.sql.prepare('SELECT my_prices_json v FROM tracked_runs WHERE product_id=?').get(id).v), {shopee: 130, momo: null, coupang: 130});
  a.cyweb.changes.set('A-100', [
    {platformId: '2', at: '2026-12-01T00:00:00.000Z', before: null, after: 0, actorName: '測試員工'},    // 留空改 0：不是調價
    {platformId: '2', at: '2026-12-05T00:00:00.000Z', before: 0, after: 150, actorName: '測試員工'},
    {platformId: '2', at: '2026-12-10T00:00:00.000Z', before: 150, after: 0, actorName: '測試員工'}]);
  const d = await (await a.call('GET', `/api/tracked/${id}`)).json();
  assert.deepEqual(d.product.myPrices, {shopee: 130, momo: null, coupang: 130});
  assert.equal(d.platforms.momo.mine, null);
  assert.equal(d.platforms.momo.gap, null);
  assert.deepEqual(d.priceChanges.map(c => [c.at.slice(0, 10), c.oldPrice, c.newPrice]), [["2026-12-10", 150, null], ["2026-12-05", null, 150]]);
});

test('登入：未登入開 ?cyweb= 網址，登入後回到同一個網址（CY Web 商品頁的按鈕）', async () => {
  const {env, identity} = createTestEnv();
  const start = await worker.fetch(new Request(ORIGIN + '/?cyweb=A-100', {redirect: 'manual'}), env);
  assert.equal(start.status, 303);
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const cookie = start.headers.getSetCookie()[0].split(';')[0];
  const back = await worker.fetch(new Request(`${ORIGIN}/auth/sso/callback?code=${identity.issueCode('0001')}&state=${state}`, {redirect: 'manual', headers: {cookie}}), env);
  assert.equal(back.headers.get('location'), '/?cyweb=A-100');
});

test('手動比價：新增、修改、刪除各一筆 audit 且同一 batch；日期與 revision 檢查；30 天內才計入平台比較', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  const id = (await (await a.call('POST', '/api/tracked', product)).json()).product.id;
  const batches = [];
  const batch = a.env.DB.batch;
  a.env.DB.batch = async list => {batches.push(list.length);return batch(list);};
  const day = offset => new Date(Date.now() + 8 * HOUR - offset * DAY).toISOString().slice(0, 10);
  const manual = {platform: 'shopee', seller: '示範店', url: 'https://shopee.tw/x', price: 250, checkedAt: day(0), note: '現場看到'};
  assert.equal((await a.call('POST', `/api/tracked/${id}/manual`, {...manual, platform: 'pchome'})).status, 400);
  assert.equal((await a.call('POST', `/api/tracked/${id}/manual`, {...manual, checkedAt: day(-1)})).status, 400);   // 明天
  const created = await a.call('POST', `/api/tracked/${id}/manual`, manual);
  assert.equal(created.status, 201);
  const mid = (await created.json()).manual.id;
  const listed = async () => (await (await a.call('GET', '/api/tracked')).json()).products[0];
  assert.deepEqual([(await listed()).platforms.shopee.min, (await listed()).platforms.shopee.warn], [250, true]);
  assert.equal((await a.call('PUT', `/api/tracked/${id}/manual/${mid}`, {...manual, price: 255, revision: 1})).status, 200);
  assert.equal((await a.call('PUT', `/api/tracked/${id}/manual/${mid}`, {...manual, price: 1, revision: 1})).status, 409);
  assert.equal((await a.call('PUT', `/api/tracked/${id}/manual/${mid}`, {...manual, price: 255, checkedAt: day(31), revision: 2})).status, 200);
  const detail = await (await a.call('GET', `/api/tracked/${id}`)).json();
  assert.deepEqual(detail.manual.map(m => [m.price, m.counted]), [[255, false]]);            // 超過 30 天，不計入
  assert.equal(detail.platforms.shopee.min, null);
  assert.equal((await a.call('DELETE', `/api/tracked/${id}/manual/${mid}?revision=2`)).status, 409);
  assert.equal((await a.call('DELETE', `/api/tracked/${id}/manual/${mid}?revision=3`)).status, 200);
  assert.deepEqual(batches, [2, 2, 2, 2]);
  assert.deepEqual(a.sql.prepare("SELECT action FROM audit_log WHERE action LIKE 'manual.%' ORDER BY id").all().map(x => x.action), ['manual.create', 'manual.update', 'manual.update', 'manual.delete']);
});

test('列表：三平台各自比較與「最需要注意」資料；待確認清單與導覽數字；最近查價', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momoResults(TITLES) : feebeeResults(['3M 1530-0 通氣膠帶 半吋 12入', 262, '示範藥局']);
  const id = (await (await a.call('POST', '/api/tracked', product)).json()).product.id;
  await a.call('POST', `/api/tracked/${id}/run`);
  const p = (await (await a.call('GET', '/api/tracked')).json()).products[0];
  assert.deepEqual([p.platforms.shopee.min, p.platforms.momo.min, p.platforms.coupang.min], [262, 259, null]);
  assert.deepEqual([p.platforms.shopee.warn, p.platforms.momo.warn, p.platforms.coupang.warn], [true, true, false]);   // 320 vs 262、300 vs 259
  assert.equal(Math.round(p.attention * 1000), 221);
  assert.equal(p.pendingCount, 1);
  const pending = await (await a.call('GET', '/api/pending')).json();
  assert.deepEqual([pending.count, pending.products.length, pending.products[0].candidates[0].listingKey], [1, 1, 'A3']);
  await a.call('PUT', `/api/tracked/${id}/judgments`, {source: 'momo', listingKey: 'A3', verdict: 'not_same'});
  assert.equal((await (await a.call('GET', '/api/pending')).json()).count, 0);
  assert.deepEqual((await (await a.call('GET', '/api/search/recent')).json()).keywords.sort(), ['3M 1530-0'].sort());
  const detail = await (await a.call('GET', `/api/tracked/${id}`)).json();
  assert.equal(detail.chart.platforms.momo.min.length, 1);
  assert.deepEqual(detail.chart.platforms.shopee.mine.map(x => x.value), [320]);
});

test('查詢關鍵字：共用關鍵字為預設，個別覆寫優先；蝦皮與酷澎共用飛比關鍵字', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momoResults(TITLES) : feebeeResults();
  const shared = (await (await a.call('POST', '/api/tracked', product)).json()).product.id;
  await a.call('POST', `/api/tracked/${shared}/run`);
  assert.deepEqual(a.fetcher.calls.map(c => [c.path, c.payload.keyword]), [['/v1/momo', '3M 1530-0'], ['/v1/feebee', '3M 1530-0']]);
  a.open();
  a.fetcher.calls.length = 0;
  const override = (await (await a.call('POST', '/api/tracked', {...product, name: '覆寫', cywebItemNo: '', momoKeyword: 'momo 專用', feebeeKeyword: '飛比專用'})).json()).product.id;
  await a.call('POST', `/api/tracked/${override}/run`);
  assert.deepEqual(a.fetcher.calls.map(c => [c.path, c.payload.keyword]), [['/v1/momo', 'momo 專用'], ['/v1/feebee', '飛比專用']]);
});

test('立即查價：分組、儲存方式 B；判斷下次查價自動套用；標題變了回待確認', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  const id = (await (await a.call('POST', '/api/tracked', product)).json()).product.id;
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momoResults(TITLES) : feebeeResults(['3M 1530-0 通氣膠帶 半吋 12入', 262, '示範藥局']);
  const run = await (await a.call('POST', `/api/tracked/${id}/run`)).json();
  assert.deepEqual([run.momoStatus, run.feebeeStatus, run.sameCount], ['ok', 'ok', 3]);
  const groups = async () => Object.fromEntries((await (await a.call('GET', `/api/tracked/${id}`)).json()).candidates.map(c => [c.listingKey.startsWith('fb:') ? 'fb' : c.listingKey, c.group]));
  assert.deepEqual(await groups(), {A1: 'same', A2: 'other', A3: 'pending', A4: 'unrelated', A5: 'same', fb: 'same'});
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM price_observations').get().n, 3);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM group_summaries').get().n, 0);   // V1.14.0 起不再寫：沒有任何畫面讀它
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='tracked.run'").get().n, 1);

  // Judgments: A3 -> same, A5 -> not the same product.
  assert.equal((await a.call('PUT', `/api/tracked/${id}/judgments`, {source: 'momo', listingKey: 'A3', verdict: 'same'})).status, 200);
  assert.equal((await a.call('PUT', `/api/tracked/${id}/judgments`, {source: 'momo', listingKey: 'A5', verdict: 'not_same'})).status, 200);
  assert.equal((await a.call('PUT', `/api/tracked/${id}/judgments`, {source: 'momo', listingKey: 'A2', verdict: 'other_package'})).status, 400); // 缺數量與單位
  assert.equal((await a.call('PUT', `/api/tracked/${id}/judgments`, {source: 'momo', listingKey: 'nope', verdict: 'same'})).status, 404);
  assert.equal((await groups()).A5, 'excluded');
  const listed = (await (await a.call('GET', '/api/tracked')).json()).products[0];
  // 同規格只剩 2 筆（不到 3 筆），其他包裝 6 入 $140 換算成 12 入 $280 一起算（V1.12.0）。
  assert.deepEqual([listed.platforms.momo.count, listed.platforms.momo.convertedCount, listed.platforms.momo.min, listed.pendingCount], [3, 1, 250, 0]);

  // Next run: the judgments apply without asking again; A3's title changes, so it is pending again.
  a.open();
  const changed = TITLES.map(x => x[1] === 'A3' ? ['3M 1530-0 通氣膠帶 12入 新包裝', 'A3', 250] : x);
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momoResults(changed) : feebeeResults();
  a.sql.exec('DELETE FROM search_cache');
  await a.call('POST', `/api/tracked/${id}/run`);
  // 飛比這次一筆都沒有：先沿用上次的清單，不清掉（V1.14.0）
  assert.deepEqual(await groups(), {A1: 'same', A2: 'other', A3: 'pending', A4: 'unrelated', A5: 'excluded', fb: 'same'});
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM latest_candidates').get().n, 6);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM tracked_runs').get().n, 2);        // 其他表只增不刪

  // Restore A5.
  assert.equal((await a.call('DELETE', `/api/tracked/${id}/judgments?source=momo&listingKey=A5`)).status, 200);
  assert.equal((await groups()).A5, 'same');
  assert.deepEqual(a.sql.prepare("SELECT action FROM audit_log WHERE action LIKE 'judgment.%' ORDER BY id").all().map(x => x.action), ['judgment.update', 'judgment.update', 'judgment.delete']);
});

test('排程：只在時間窗內、一次只處理 1 個到期商品、查完 7–14 天後；被節流延後 1 小時', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momoResults(TITLES) : feebeeResults();
  const ids = [];
  for (const [i, name] of ['甲', '乙', '丙'].entries()) {
    a.cyweb.set('S-' + i, {name, spec: '1530-0', unit: '盒', prices: {1: 320, 2: 300}});      // 排程只查有填網路價的商品
    ids.push((await (await a.call('POST', '/api/tracked', {...product, name, cywebItemNo: 'S-' + i})).json()).product.id);
  }
  const base = Date.parse('2026-11-16T02:00:00Z'); // 10:00 Taipei
  ids.forEach((id, i) => a.sql.prepare('UPDATE tracked_products SET next_run_at=? WHERE id=?').run(base - (3 - i) * 1000, id));
  a.sql.prepare('UPDATE tracked_products SET next_run_at=? WHERE id=?').run(base + DAY, ids[2]); // 丙 not due

  assert.equal(await runScheduled(a.env, {now: Date.parse('2026-11-15T15:00:00Z')}), null); // 23:00 Taipei: outside the window
  assert.equal(a.fetcher.calls.length, 0);

  const first = await runScheduled(a.env, {now: base});
  assert.equal(first.id, ids[0]);                       // earliest next_run_at first
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM tracked_runs').get().n, 1);
  const next = a.sql.prepare('SELECT next_run_at FROM tracked_products WHERE id=?').get(ids[0]).next_run_at;
  assert(next >= base + 6 * DAY && next <= base + 15 * DAY);
  const hour = new Date(next + 8 * HOUR).getUTCHours();
  assert(hour >= 8 && hour < 22);
  assert.equal(a.sql.prepare("SELECT trigger FROM tracked_runs").get().trigger, 'schedule');

  a.open();
  assert.equal((await runScheduled(a.env, {now: base + 1000})).id, ids[1]);
  assert.equal(await runScheduled(a.env, {now: base + 2000}), null); // 丙 is not due

  // Throttled momo: the product waits one hour, the Feebee result is still stored.
  a.sql.prepare('UPDATE tracked_products SET next_run_at=? WHERE id=?').run(base, ids[2]);
  a.sql.exec('DELETE FROM search_cache');
  a.sql.prepare("UPDATE upstream_state SET last_request_at=? WHERE upstream='momo'").run(Date.now());
  const throttled = await runScheduled(a.env, {now: base + 3000});
  assert.equal(throttled.momoStatus, 'rate_limited');
  assert.equal(a.sql.prepare('SELECT next_run_at FROM tracked_products WHERE id=?').get(ids[2]).next_run_at, base + 3000 + HOUR);
  const run = a.sql.prepare('SELECT * FROM tracked_runs WHERE product_id=?').get(ids[2]);
  assert.deepEqual([run.momo_status, run.feebee_status], ['rate_limited', 'ok']);

  // 清單的「最近一次查價」從商品欄位讀，不再翻 tracked_runs；momo 這次沒查到可用結果，保留上次可用時間（這件沒有）
  const fresh = id => list.find(p => p.id === id).freshness;
  let list = (await (await a.call('GET', '/api/tracked')).json()).products;
  assert.deepEqual(fresh(ids[2]), {momo_status: 'rate_limited', feebee_status: 'ok', momoAt: null, feebeeAt: run.finished_at});
  const firstRun = a.sql.prepare('SELECT finished_at FROM tracked_runs WHERE product_id=?').get(ids[0]).finished_at;
  assert.deepEqual(fresh(ids[0]), {momo_status: 'ok', feebee_status: 'ok', momoAt: firstRun, feebeeAt: firstRun});
  a.sql.prepare('UPDATE tracked_products SET next_run_at=? WHERE id=?').run(base, ids[0]);
  a.sql.exec('DELETE FROM search_cache');
  a.sql.prepare("UPDATE upstream_state SET last_request_at=? WHERE upstream='momo'").run(Date.now());
  await runScheduled(a.env, {now: base + 4000});
  list = (await (await a.call('GET', '/api/tracked')).json()).products;
  assert.deepEqual([fresh(ids[0]).momo_status, fresh(ids[0]).momoAt], ['rate_limited', firstRun]);
  a.sql.prepare('DELETE FROM tracked_runs').run();      // 證明清單不依賴查價紀錄
  list = (await (await a.call('GET', '/api/tracked')).json()).products;
  assert.equal(fresh(ids[0]).momo_status, 'rate_limited');
});

test('百件清單：重送新增、待確認摘要、舊輪次人工判斷',async t=>{
  const a=await setup();
  t.after(a.fetcher.restore);
  const requestId=crypto.randomUUID();
  await a.call('POST','/api/tracked',{...product,requestId});
  await a.call('POST','/api/tracked',{...product,requestId});
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM tracked_products').get().n,1);
  a.sql.prepare("INSERT INTO latest_candidates(product_id,source,listing_key,title,grp,parsed_json,run_id) VALUES (?,'momo','A','新包裝','pending','{}','new')").run(requestId);
  assert.equal((await a.call('PUT','/api/tracked/'+requestId+'/judgments',{source:'momo',listingKey:'A',runId:'old',verdict:'same'})).status,409);
  assert.deepEqual(await (await a.call('GET','/api/pending?view=count')).json(),{count:1});
  const groups=await (await a.call('GET','/api/pending?view=groups')).json();
  assert.equal(groups.products[0].count,1);
  assert.deepEqual([groups.products[0].shopee,groups.products[0].momo,groups.products[0].coupang],[0,1,0]); // 三平台各幾筆（V1.10.5）
  assert.equal(groups.products[0].candidates,undefined);
});

test('改型號後立刻用本輪候選重新歸類；型號可以留空，留空時全部待確認（清單第 12、14 項）', async t => {
  const a = await setup();
  t.after(a.fetcher.restore);
  const wrong = {...product, model: 'TEST-CSD-100'};
  const created = (await (await a.call('POST', '/api/tracked', wrong)).json()).product;
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momoResults(TITLES) : feebeeResults(['醫療紙膠帶 半吋 12入', 262, '示範藥局']);
  await a.call('POST', `/api/tracked/${created.id}/run`);
  const groups = async () => Object.fromEntries((await (await a.call('GET', `/api/tracked/${created.id}`)).json()).candidates.map(c => [c.listingKey.startsWith('fb:') ? 'fb' : c.listingKey, c.group]));
  // 標題寫了別的型號 → 不相關；標題沒寫型號 → 待確認
  assert.deepEqual(await groups(), {A1: 'unrelated', A2: 'unrelated', A3: 'unrelated', A4: 'unrelated', A5: 'unrelated', fb: 'pending'});
  const current = (await (await a.call('GET', `/api/tracked/${created.id}`)).json()).product;
  assert.equal((await a.call('PUT', `/api/tracked/${created.id}`, {...product, revision: current.revision})).status, 200);
  assert.deepEqual(await groups(), {A1: 'same', A2: 'other', A3: 'pending', A4: 'unrelated', A5: 'same', fb: 'pending'});
  const next = (await (await a.call('GET', `/api/tracked/${created.id}`)).json()).product;
  assert.equal((await a.call('PUT', `/api/tracked/${created.id}`, {...product, model: '', revision: next.revision})).status, 200);
  assert.deepEqual(new Set(Object.values(await groups())), new Set(['pending']));
  const noModel = await a.call('POST', '/api/tracked', {...product, name: '沒有型號的商品', model: '', cywebItemNo: ''});
  assert.equal(noModel.status, 201);
});
