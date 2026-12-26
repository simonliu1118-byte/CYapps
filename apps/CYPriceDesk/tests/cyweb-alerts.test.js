import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {cywebAlerts, syncCywebAlerts} from '../src/cyweb-alerts.js';
import {createTestEnv} from './support/env.js';
import {installFakeFetcher} from './support/fake-fetcher.js';

const ORIGIN = 'https://pricedesk.test';
const product = {name: '3M 紙膠帶 半吋 12入', model: '1530-0', attributes: {尺寸: '0.5吋'}, packageQuantity: 12, packageUnit: '入', cywebItemNo: 'A-100', keyword: '3M 1530-0',
  myUrls: {shopee: 'https://shopee.tw/example'}};
const momo = price => ({status: 'ok', raw_count: 1, checked_at: '2026-11-16T02:00:00+00:00',
  results: [{title: '3M 1530-0 通氣膠帶 半吋 12入', code: 'A1', price, relevance: 1, match_label: '型號相關', url: 'https://www.momoshop.com.tw/product/A1'}]});
const feebee = {status: 'ok', checked_at: '2026-11-16T02:00:00+00:00', source_url: 'https://feebee.com.tw/s/x/',
  markets: {shopee: {status: 'ok', results: []}, coupang: {status: 'ok', results: []}}};

async function setup(t) {
  const a = createTestEnv();
  const fetcher = installFakeFetcher();
  t.after(fetcher.restore);
  const cookie = a.identity.cookieFor('0001');
  const call = (method, path, json) => worker.fetch(new Request(ORIGIN + path, {
    method, headers: {cookie, ...(json ? {'content-type': 'application/json'} : {})}, body: json ? JSON.stringify(json) : undefined}), a.env);
  const sql = a.env.DB.sqlite;
  const run = async (id, momoPrice) => {
    fetcher.respond = ({path}) => path === '/v1/momo' ? momo(momoPrice) : feebee;
    sql.exec('DELETE FROM search_cache');
    sql.prepare('UPDATE upstream_state SET last_request_at=0, blocked_until=0').run();
    assert.equal((await call('POST', `/api/tracked/${id}/run`)).status, 200);
  };
  return {...a, call, run};
}

const platform = (warn, median) => ({warn, median});
const fake = (over = {}) => ({cywebItemNo: 'A-1', isTest: false, cyweb: {status: 'ok', live: true},
  platforms: {shopee: platform(false, null), momo: platform(true, 250), coupang: platform(false, 90)}, ...over});

test('要看的商品：連動、不是測試、CY Web 讀得到、有平台差 5% 以上；簽章不含價格，市場中位數變了才變', async () => {
  const [one] = await cywebAlerts([fake()]);
  assert.equal(one.itemNo, 'A-1');
  assert.match(one.signature, /^[0-9a-f]{24}$/);
  assert.equal(JSON.stringify(one).includes('250'), false);
  assert.deepEqual(await cywebAlerts([fake({cywebItemNo: ''}), fake({isTest: true}), fake({cyweb: {status: 'not_found'}}),
    fake({platforms: {shopee: platform(false, 1), momo: platform(false, 1), coupang: platform(false, 1)}})]), []);
  const [same] = await cywebAlerts([fake({platforms: {shopee: platform(false, 10), momo: platform(true, 250), coupang: platform(false, 99)}})]);
  assert.equal(same.signature, one.signature);   // 沒紅的平台變動不算
  const [moved] = await cywebAlerts([fake({platforms: {shopee: platform(false, null), momo: platform(true, 240), coupang: platform(false, 90)}})]);
  assert.notEqual(moved.signature, one.signature);
});

test('排程每小時整點把整份清單送給 CY Web；CY Web 讀不到或通知失敗時不送、不出錯', async t => {
  const a = await setup(t);
  a.cyweb.set('A-100', {prices: {1: 320, 2: 300}});   // momo 售價 300
  const id = (await (await a.call('POST', '/api/tracked', product)).json()).product.id;
  await a.run(id, 259);                                // momo 中位數 259：高 15.8%，要看
  let pending;
  const tick = async at => { worker.scheduled({scheduledTime: Date.parse(at)}, a.env, {waitUntil: promise => { pending = promise; }}); await pending; };
  await tick('2026-12-26T09:20:00Z');                 // 不是整點那一輪：不讀清單、不送
  assert.equal(a.notifier.sent.length, 0);
  await tick('2026-12-26T10:00:00Z');                 // 整點那一輪才同步鈴鐺
  assert.equal(a.notifier.sent.length, 1);
  assert.deepEqual(a.notifier.sent[0].map(x => x.itemNo), ['A-100']);
  await a.run(id, 295);                                // 差 1.7%：不用看，下一次送空清單
  assert.deepEqual((await syncCywebAlerts(a.env)), {flagged: 0, changed: 0, cleared: 0, total: 0});
  assert.deepEqual(a.notifier.sent.at(-1), []);
  a.cyweb.down = true;
  const before = a.notifier.sent.length;
  assert.equal(await syncCywebAlerts(a.env), null);    // 不能用不完整的清單把鈴鐺清空
  assert.equal(a.notifier.sent.length, before);
  a.cyweb.down = false; a.notifier.down = true;
  assert.equal(await syncCywebAlerts(a.env), null);
  assert.equal(await syncCywebAlerts({...a.env, CYWEB_NOTIFY: undefined}), null);
});
