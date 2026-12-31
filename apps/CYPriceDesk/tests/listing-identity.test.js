// V1.14.0（使用者 2026-12-28：「可以先改」「比價不管分類，只比有填寫網路價的」）：查價來源修正。
// 飛比每次給的連結都不一樣，判斷不能再跟著連結走；突然查不到時不能把舊清單清空；只查有網路價的商品。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker from '../src/index.js';
import {runScheduled} from '../src/tracking-run.js';
import {planCarry} from '../src/listing-carry.js';
import {effectiveKeywords, fullKeyword, wideKeyword, wideKeywords} from '../src/keywords.js';
import {toListings} from '../public/catalog-core.js';
import {searchHealth} from '../public/compare.js';
import {createTestEnv} from './support/env.js';
import {installFakeFetcher} from './support/fake-fetcher.js';

const ORIGIN = 'https://pricedesk.test', HOUR = 3600000, DAY = 24 * HOUR;
const BASE = Date.parse('2026-12-29T02:00:00Z');       // 10:00 台北
const swab = {name: '中衛酒精棉片 200片', model: '', attributes: {}, packageQuantity: 1, packageUnit: '盒', keyword: '中衛 酒精棉片 200片'};
const momo = (...items) => ({status: 'ok', raw_count: items.length, checked_at: '2026-12-29T02:00:00+00:00',
  results: items.map(([title, code, price]) => ({title, code, price, relevance: 1, match_label: '', url: 'https://www.momoshop.com.tw/product/' + code}))});
let link = 0;
// 每次呼叫連結都不同，和真的飛比一樣。
const rows = (items, merchant) => items.map(([title, price, seller = '', image = '']) => ({title, price, seller, image, merchant, url: `https://feebee.com.tw/product_redirect/?token=${++link}`}));
const feebee = (shopee = [], coupang = []) => ({status: 'ok', checked_at: '2026-12-29T02:00:00+00:00', source_url: 'https://feebee.com.tw/s/x/',
  markets: {shopee: {status: shopee.length ? 'ok' : 'no_match', results: rows(shopee, '蝦皮購物')}, coupang: {status: coupang.length ? 'ok' : 'no_match', results: rows(coupang, 'Coupang 酷澎')}}});

async function setup(t, prices = {1: 130}) {
  const shared = createTestEnv(), fetcher = installFakeFetcher(), sql = shared.env.DB.sqlite;
  t.after(fetcher.restore);
  const cookie = shared.identity.cookieFor('0001');
  const call = async (method, path, json) => {
    const response = await worker.fetch(new Request(ORIGIN + path, {method, redirect: 'manual', headers: {cookie, ...(json ? {'content-type': 'application/json'} : {})}, body: json ? JSON.stringify(json) : undefined}), shared.env);
    return {status: response.status, data: await response.json()};
  };
  shared.cyweb.set('A00194', {name: swab.name, spec: '200片', unit: '盒', prices});
  const add = async (body = {}) => (await call('POST', '/api/tracked', {...swab, cywebItemNo: 'A00194', ...body})).data.product.id;
  const fresh = () => sql.exec('DELETE FROM search_cache; UPDATE upstream_state SET last_request_at=0, blocked_until=0');
  const run = async id => { fresh(); const r = await call('POST', `/api/tracked/${id}/run`); assert.equal(r.status, 200); return r.data; };
  const detail = async id => (await call('GET', `/api/tracked/${id}`)).data;
  const due = (id, at = BASE) => { fresh(); sql.prepare('UPDATE tracked_products SET next_run_at=? WHERE id=?').run(at, id); };
  const product = id => { const r = sql.prepare('SELECT * FROM tracked_products WHERE id=?').get(id); return {...r, state: JSON.parse(r.source_state_json)}; };
  return {...shared, fetcher, sql, call, add, run, detail, due, product, fresh};
}

test('識別碼：連結全換也一樣；圖片、賣家、標題不同就是不同賣場；同一賣場同標題多個價格分開；有商品編號就用編號', () => {
  const items = [['酒精棉片', 99, 'A店', 'https://img.example/1.jpg'], ['酒精棉片', 105, 'B店', 'https://img.example/1.jpg'], ['酒精棉片 2盒', 180, 'A店', 'https://img.example/2.jpg']];
  const keys = list => toListings('shopee', rows(list)).map(l => l.key);
  const first = keys(items);
  assert.deepEqual(keys(items), first);
  assert.equal(new Set(first).size, 3);
  assert(first.every(k => /^fb:[0-9a-f]{32}$/.test(k)));
  assert.notEqual(keys([['酒精棉片', 99, 'A店', 'https://img.example/9.jpg']])[0], first[0]);
  assert.equal(keys([['酒精棉片', 77, 'A店', 'https://img.example/1.jpg']])[0], first[0]);              // 只有價格變：同一個賣場
  assert.deepEqual(keys([['酒精棉片', 99, 'A店', 'https://img.example/1.jpg'], ['酒精棉片', 120, 'A店', 'https://img.example/1.jpg']]), [first[0] + ':99', first[0] + ':120']);
  assert.equal(toListings('shopee', [{title: 'x', price: 1, url: 'https://shopee.tw/product/12345/67890', seller: 'A店'}])[0].key, 'shopee:12345.67890');
  assert.equal(toListings('momo', [{title: 'x', price: 1, url: 'https://www.momoshop.com.tw/product/1', code: '1'}])[0].key, '1');
});

test('同一頁的連結全部換掉後，人工判斷、頁面核對價仍然有效；圖片換了也接得回來並留下紀錄', async t => {
  const a = await setup(t), id = await a.add();
  const page = image => feebee([['中衛酒精棉片 200片', 99, 'A店', image], ['中衛酒精棉片 2盒', 180, 'B店', image], ['紗布', 50, 'C店', image]]);
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momo() : page('https://img.example/1.jpg');
  await a.run(id);
  const keyOf = async seller => (await a.detail(id)).candidates.find(c => c.seller === seller).listingKey;
  const judge = body => a.call('PUT', `/api/tracked/${id}/judgments`, {source: 'shopee', ...body});
  assert.equal((await judge({listingKey: await keyOf('A店'), verdict: 'same'})).status, 200);
  assert.equal((await judge({listingKey: await keyOf('B店'), verdict: 'other_package', packageQuantity: 2, packageUnit: '盒'})).status, 200);
  assert.equal((await judge({listingKey: await keyOf('C店'), verdict: 'not_same'})).status, 200);
  assert.equal((await a.call('PUT', `/api/tracked/${id}/page-checks`, {source: 'shopee', listingKey: await keyOf('A店'), price: 95})).status, 200);
  const state = async () => (await a.detail(id)).candidates.map(c => [c.seller, c.group, c.pageCheck?.price ?? null]).sort();
  const expected = [['A店', 'same', 95], ['B店', 'other', null], ['C店', 'excluded', null]];
  assert.deepEqual(await state(), expected);

  await a.run(id);                                                             // 連結全換
  assert.deepEqual(await state(), expected);
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='judgment.carry'").get().n, 0);

  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momo() : page('https://img.example/2.jpg');   // 圖片網址也換
  await a.run(id);
  assert.deepEqual(await state(), expected);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM listing_judgments').get().n, 3);                  // 搬移，不是多一份
  const log = a.sql.prepare("SELECT actor_name, after_json FROM audit_log WHERE action='judgment.carry'").all();
  assert.equal(log.length, 1);
  assert.deepEqual([log[0].actor_name, JSON.parse(log[0].after_json).judgments, JSON.parse(log[0].after_json).checks], ['系統（查價）', 3, 1]);
  assert((await a.call('GET', '/api/audit')).data.entries.some(e => e.action === 'judgment.carry' && e.detail));
});

test('分不出是哪一筆，或以前的判斷互相矛盾時，不套用，回到待確認並說明原因', async t => {
  const row = (listing_key, seller, verdict = 'same', at = '2026-12-01') => ({listing_key, seller, title_snapshot: '棉片', verdict, at});
  const now = (key, seller) => ({key, title: '棉片', seller});
  assert.deepEqual(planCarry('shopee', [now('n1', 'A店')], [row('o1', 'A店')]).moves.map(m => m.to), ['n1']);
  assert.deepEqual([...planCarry('shopee', [now('n1', 'A店')], [row('o1', null)]).recheck], ['n1']);           // 舊判斷不知道賣家
  assert.deepEqual(planCarry('shopee', [now('n1', 'B店')], [row('o1', 'A店')]), {moves: [], recheck: new Set()});   // 別的賣家：和它無關
  assert.deepEqual([...planCarry('shopee', [now('n1', 'A店'), now('n2', 'A店')], [row('o1', 'A店')]).recheck], ['n1', 'n2']);
  assert.deepEqual([...planCarry('shopee', [now('n1', 'A店')], [row('o1', 'A店'), row('o2', 'A店', 'not_same')]).recheck], ['n1']);
  assert.equal(planCarry('shopee', [now('n1', 'A店')], [row('o1', 'A店'), row('o2', 'A店', 'same', '2026-12-20')]).moves[0].row.listing_key, 'o2');
  assert.deepEqual(planCarry('shopee', [now('o1', 'A店')], [row('o1', 'A店')]).moves, []);                     // 還在原本的識別碼

  const a = await setup(t), id = await a.add({model: '1530-0', name: '3M 1530-0 膠帶', keyword: '3M 1530-0'});
  const title = '3M 1530-0 通氣膠帶 1盒';
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momo() : feebee([[title, 99, 'A店']]);
  a.sql.prepare("INSERT INTO listing_judgments (product_id,source,listing_key,verdict,title_snapshot,decided_at,decided_by) VALUES (?,'shopee','https://feebee.com.tw/old','not_same',?,'2026-12-01','x')").run(id, title);
  await a.run(id);
  const [c] = (await a.detail(id)).candidates;
  assert.equal(c.group, 'pending');
  assert.match(c.parsed.reason, /以前判斷過/);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM listing_judgments').get().n, 1);                         // 舊判斷不刪
});

test('突然查不到：沿用上次的清單，不寫價格紀錄；連續三天都沒有才清掉；中間找到就重新計算', async t => {
  const a = await setup(t), id = await a.add({cywebItemNo: 'A00194', feebeeKeyword: '酒精棉片'});
  const full = ({path}) => path === '/v1/momo' ? momo() : feebee([['中衛酒精棉片 200片', 99, 'A店']]), empty = ({path}) => path === '/v1/momo' ? momo() : feebee();
  a.fetcher.respond = full;
  await a.run(id);
  const count = () => a.sql.prepare('SELECT COUNT(*) n FROM latest_candidates').get().n;
  const yesterday = () => a.sql.prepare("UPDATE tracked_products SET source_state_json=json_set(source_state_json,'$.shopee.missDay','2026-01-01') WHERE id=?").run(id);
  a.fetcher.respond = empty;
  await a.run(id); await a.run(id); await a.run(id);
  assert.deepEqual([count(), a.product(id).state.shopee.miss], [1, 1]);            // 同一天按很多次只算一次
  const p = (await a.call('GET', '/api/tracked')).data.products[0];
  assert.equal(p.search.shopee.miss, 1); assert(p.search.shopee.foundAt);
  yesterday(); await a.run(id);
  assert.deepEqual([count(), a.product(id).state.shopee.miss], [1, 2]);
  a.fetcher.respond = full; await a.run(id);
  assert.deepEqual([count(), a.product(id).state.shopee.miss], [1, 0]);
  a.fetcher.respond = empty;
  for (const expected of [1, 1, 0]) { yesterday(); await a.run(id); assert.equal(count(), expected); }
});

test('完整品名找不到才用放寬的字再找一次；放寬找到的一律待確認，人判斷後就照判斷', async t => {
  const a = await setup(t, {1: 130, 2: 130}), id = await a.add({name: '3M 1530-0 通氣膠帶 白 1盒', model: '1530-0', keyword: '3M 1530-0 通氣膠帶 白 1盒'});
  const hit = ['3M 1530-0 通氣膠帶 1盒', 99, 'A店'];
  a.fetcher.respond = ({path, payload}) => path === '/v1/momo' ? momo(['3M 1530-0 通氣膠帶 1盒', 'M1', 120]) : payload.keyword === '3M 1530-0 通氣膠帶' ? feebee([hit]) : feebee();
  await a.run(id);
  assert.deepEqual(a.fetcher.calls.map(c => [c.path, c.payload.keyword]), [['/v1/momo', '3M 1530-0 通氣膠帶 白 1盒'], ['/v1/feebee', '3M 1530-0 通氣膠帶 白 1盒'], ['/v1/feebee', '3M 1530-0 通氣膠帶']]);
  let d = await a.detail(id);
  const at = source => d.candidates.find(c => c.source === source);
  assert.deepEqual([at('momo').group, at('shopee').group], ['same', 'pending']);
  assert.match(at('shopee').parsed.reason, /放寬/);
  assert.equal(d.product.search.shopee.words, '3M 1530-0 通氣膠帶');
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM price_observations WHERE source='shopee'").get().n, 0);
  // 編輯商品重新分組也不會讓它偷偷計入
  assert.equal((await a.call('PUT', `/api/tracked/${id}`, {...swab, name: d.product.name, model: '1530-0', keyword: d.product.keyword, cywebItemNo: 'A00194', revision: d.product.revision})).status, 200);
  d = await a.detail(id);
  assert.equal(at('shopee').group, 'pending');
  assert.equal((await a.call('PUT', `/api/tracked/${id}/judgments`, {source: 'shopee', listingKey: at('shopee').listingKey, verdict: 'same'})).status, 200);
  await a.run(id);
  d = await a.detail(id);
  assert.equal(at('shopee').group, 'same');
});

test('只補查失敗的來源：另一個來源的結果沿用，不再查一次', async t => {
  const a = await setup(t, {1: 130, 2: 130}), id = await a.add();
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? {status: 'network_error', results: []} : feebee([['中衛酒精棉片 200片', 99, 'A店']]);
  a.due(id);
  const first = await runScheduled(a.env, {now: BASE});
  assert.deepEqual([first.momoStatus, first.feebeeStatus], ['network_error', 'ok']);
  assert.equal(a.product(id).next_run_at, BASE + HOUR);
  const feebeeAt = a.product(id).last_feebee_ok_at;
  a.fetcher.calls.length = 0; a.fresh();
  a.fetcher.respond = () => momo(['中衛酒精棉片 200片', 'M1', 120]);
  const second = await runScheduled(a.env, {now: BASE + HOUR});
  assert.deepEqual([second.momoStatus, second.feebeeStatus], ['ok', 'kept']);
  assert.deepEqual(a.fetcher.calls.map(c => c.path), ['/v1/momo']);
  const p = a.product(id);
  assert.deepEqual([p.last_momo_status, p.last_feebee_status, p.last_feebee_ok_at], ['ok', 'ok', feebeeAt]);
  assert(p.next_run_at >= BASE + 6 * DAY);
  assert.deepEqual((await a.detail(id)).candidates.map(c => c.source).sort(), ['momo', 'shopee']);
});

test('momo 讀不出商品的頁面：隔天補查一次，再不行就照一般時間，不會每小時一直查', async t => {
  const a = await setup(t, {2: 130}), id = await a.add({momoKeyword: '酒精棉片'});
  a.fetcher.respond = () => ({status: 'format_changed', results: [], shape: {items: 0}});
  a.due(id);
  await runScheduled(a.env, {now: BASE});
  let p = a.product(id);
  assert(p.next_run_at > BASE + 10 * HOUR && p.next_run_at < BASE + 2 * DAY);
  assert.deepEqual(p.state.retry, ['momo']);
  a.due(id, BASE + DAY);
  await runScheduled(a.env, {now: BASE + DAY});
  p = a.product(id);
  assert(p.next_run_at >= BASE + 7 * DAY);
  assert.deepEqual([p.state.retry, p.state.momoUnreadable], [[], 2]);
});

test('排程只查有網路價的商品：沒有網路價的不查；網路價都清掉的跑一次拿掉舊候選，之後不再排；填回來馬上輪到', async t => {
  const a = await setup(t), id = await a.add();
  a.cyweb.set('FREE', {name: '沒有網路價', prices: {}});
  const free = await a.add({name: '沒有網路價', cywebItemNo: 'FREE'}), plain = await a.add({name: '沒有品號', cywebItemNo: ''});
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momo() : feebee([['中衛酒精棉片 200片', 99, 'A店']]);
  for (const x of [free, plain]) a.due(x, BASE - DAY);
  a.due(id);
  assert.equal((await runScheduled(a.env, {now: BASE})).id, id);
  a.fresh();
  assert.equal(await runScheduled(a.env, {now: BASE + 600000}), null);
  assert.deepEqual(a.fetcher.calls.map(c => c.path), ['/v1/feebee']);               // 只有蝦皮有網路價：不查 momo

  a.cyweb.set('A00194', {name: swab.name, prices: {1: 0}});
  await a.call('GET', '/api/tracked');                                              // 每小時同步會更新快取的售價
  a.due(id); a.fetcher.calls.length = 0;
  assert.equal((await runScheduled(a.env, {now: BASE})).id, id);
  assert.equal(a.fetcher.calls.length, 0);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM latest_candidates').get().n, 0);
  assert.equal(await runScheduled(a.env, {now: BASE + DAY}), null);
  a.cyweb.set('A00194', {name: swab.name, prices: {1: 125}});
  await a.call('GET', '/api/tracked'); a.fresh();
  assert.equal((await runScheduled(a.env, {now: BASE + 2 * DAY})).id, id);
});

test('自家賣場：蝦皮名稱包含志遠書局就不列入；酷澎價格和我們一樣的先請人確認，不直接計入', async t => {
  const a = await setup(t, {1: 130, 3: 120}), id = await a.add({name: '3M 1530-0 膠帶', model: '1530-0', keyword: '3M 1530-0'});
  const title = '3M 1530-0 通氣膠帶 1盒';
  a.fetcher.respond = ({path}) => path === '/v1/momo' ? momo() : feebee([[title, 130, '【志遠書局】中醫用品'], [title, 99, '別人的店']], [[title, 120], [title + ' 特價', 110]]);
  await a.run(id);
  const d = await a.detail(id);
  assert.deepEqual(d.candidates.filter(c => c.source === 'shopee').map(c => c.seller), ['別人的店']);
  assert.deepEqual(d.candidates.filter(c => c.source === 'coupang').map(c => [c.price, c.group]).sort(), [[110, 'same'], [120, 'pending']]);
  assert.match(d.candidates.find(c => c.price === 120).parsed.reason, /自己的賣場/);
  assert.equal((await a.call('POST', '/api/own-stores', {source: 'shopee', name: '志遠', match: 'contains'})).status, 400);   // 太短會誤刪別人的
  assert.equal((await a.call('POST', '/api/own-stores', {source: 'shopee', name: '別人的店', match: 'startsWith'})).status, 400);
});

test('搜尋字：開頭的 (掛)(護)(單) 記號拿掉；放寬時拿掉號數、尺寸、顏色、數量、版本；自己填的關鍵字不動', () => {
  assert.equal(fullKeyword({name: '(掛)經絡圖', keyword: '掛 經絡圖'}), '經絡圖');
  assert.equal(fullKeyword({name: '掛鉤', keyword: '掛鉤'}), '掛鉤');
  assert.equal(fullKeyword({name: '單 人床', keyword: '單 人床'}), '單 人床');
  for (const [from, to] of [['拔罐杯#1', '拔罐杯'], ['洞巾-粉 30*32cm 500張', '洞巾'], ['和豐Hi-Touch PVC無粉手套 XL', '和豐 PVC無粉手套'],
    ['IM竹炭腰帶 M WB-551', 'IM竹炭腰帶 WB-551'], ['推拿學 承啟版/平裝', '推拿學'], ['膠囊#2 紅白100入', '膠囊 紅白'], ['3M 1530-1', ''], ['3M 通氣膠帶 白 1盒', '3M 通氣膠帶'], ['拔罐杯', '']]) assert.equal(wideKeyword(from), to, from);
  const p = {name: '拔罐杯#1', keyword: '拔罐杯#1', momoKeyword: 'momo 專用', feebeeKeyword: ''};
  assert.deepEqual([effectiveKeywords(p), wideKeywords(p)], [{momo: 'momo 專用', feebee: '拔罐杯#1'}, {momo: '', feebee: '拔罐杯'}]);
});

test('飛比整批查不到時提醒：看最近有查價的那天，至少 10 件且過半沒有結果', () => {
  const p = (at, miss, prices = {shopee: 100, momo: null, coupang: null}) => ({myPrices: prices, freshness: {feebeeAt: at}, search: {shopee: {miss}}});
  const day = '2026-12-27T03:00:00.000Z', before = '2026-12-26T03:00:00.000Z';
  const of = (n, missed, at = day) => Array.from({length: n}, (_, i) => p(at, i < missed ? 1 : 0));
  assert.deepEqual(searchHealth(of(20, 12)), {day: '2026-12-27', checked: 20, missed: 12});
  assert.equal(searchHealth(of(20, 10)), null);
  assert.equal(searchHealth(of(9, 9)), null);
  assert.equal(searchHealth([...of(20, 20, before), ...of(20, 1)]), null);                                   // 已經恢復
  assert.equal(searchHealth(of(20, 20).map(x => ({...x, myPrices: {shopee: null, momo: 100, coupang: null}}))), null);
});

test('0012：舊判斷補上賣家，查不到的留空；頁面核對價補上標題；自家蝦皮候選拿掉，判斷一筆都不少', () => {
  const db = new DatabaseSync(':memory:'), dir = new URL('../migrations/', import.meta.url);
  const files = fs.readdirSync(dir).sort(), sql = f => fs.readFileSync(new URL(f, dir), 'utf8');
  for (const f of files.filter(f => f < '0012')) db.exec(sql(f));
  const candidate = db.prepare("INSERT INTO latest_candidates (product_id,source,listing_key,title,price,seller,url,grp,parsed_json,run_id) VALUES ('p',?,?,?,1,?,'','pending','{}','r')");
  candidate.run('shopee', 'k1', '同一筆', 'A店'); candidate.run('shopee', 'new2', '只有一筆同標題', 'B店');
  candidate.run('shopee', 'new3', '兩家同標題', 'C店'); candidate.run('shopee', 'new4', '兩家同標題', 'D店'); candidate.run('shopee', 'own', '我們的', '志遠 書局 官方');
  const judge = db.prepare("INSERT INTO listing_judgments (product_id,source,listing_key,verdict,title_snapshot,decided_at,decided_by) VALUES ('p','shopee',?,'same',?,'t','x')");
  judge.run('k1', '同一筆'); judge.run('k2', '只有一筆同標題'); judge.run('k3', '兩家同標題'); judge.run('k5', '從價格紀錄找');
  db.exec("INSERT INTO price_observations (run_id,product_id,source,listing_key,seller,title,price,url,observed_at) VALUES ('r','p','shopee','k5','E店','從價格紀錄找',1,'','t')");
  db.exec("INSERT INTO page_price_checks (product_id,source,listing_key,available,price,checked_on,checked_at,checked_by) VALUES ('p','shopee','k2',1,9,'2026-12-20','t','x')");
  db.exec(sql('0012_stable_listing_identity.sql'));
  assert.deepEqual(db.prepare('SELECT listing_key k, seller s FROM listing_judgments ORDER BY k').all().map(r => [r.k, r.s]), [['k1', 'A店'], ['k2', 'B店'], ['k3', null], ['k5', 'E店']]);
  assert.deepEqual({...db.prepare('SELECT title_snapshot t, seller s FROM page_price_checks').get()}, {t: '只有一筆同標題', s: 'B店'});
  assert.deepEqual(db.prepare('SELECT listing_key k FROM latest_candidates ORDER BY k').all().map(r => r.k), ['k1', 'new2', 'new3', 'new4']);
  assert.equal(db.prepare("SELECT match FROM own_stores WHERE source='shopee'").get().match, 'contains');
});
