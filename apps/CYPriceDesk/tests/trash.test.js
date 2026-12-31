// 垃圾桶（使用者 2026-12-13）：刪除先進垃圾桶，30 天後永久刪除；管理員可以救回或立即永久刪除。
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {purgeExpired} from '../src/trash.js';
import {createTestEnv} from './support/env.js';
import {installFakeFetcher} from './support/fake-fetcher.js';

const ORIGIN = 'https://pricedesk.test';
const DAY = 24 * 3600 * 1000;
const OWN_TABLES = ['tracked_runs', 'latest_candidates', 'price_observations', 'group_summaries', 'listing_judgments', 'manual_comparisons', 'grok_tasks', 'grok_task_items', 'grok_questions'];
const product = {name: '3M 紙膠帶 半吋 12入', model: '1530-0', attributes: {尺寸: '0.5吋'}, packageQuantity: 12, packageUnit: '入', keyword: '3M 1530-0', myUrls: {}};
const momo = titles => ({status: 'ok', raw_count: titles.length, checked_at: '2026-11-16T02:00:00+00:00',
  results: titles.map(([title, code, price]) => ({title, code, price, relevance: 1, match_label: '型號相關', url: 'https://www.momoshop.com.tw/product/' + code}))});
const feebee = {status: 'ok', checked_at: '2026-11-16T02:00:00+00:00', source_url: 'https://feebee.com.tw/s/x/', markets: {shopee: {status: 'ok', results: []}, coupang: {status: 'ok', results: []}}};

async function setup(t) {
  const shared = createTestEnv();
  const fetcher = installFakeFetcher();
  t.after(fetcher.restore);
  // Listings carry the model of the keyword, so every product in a test gets same-spec prices of its own.
  fetcher.respond = ({path, payload}) => {
    const model = String(payload.keyword).split(' ').pop();
    return path === '/v1/momo' ? momo([[`3M ${model} 通氣膠帶 半吋 12入`, 'A1', 259], [`3M ${model} 通氣膠帶 12入`, 'A3', 250]]) : feebee;
  };
  const cookies = {user: shared.identity.cookieFor('0001'), admin: shared.identity.cookieFor('0002', 'ADMIN'), owner: shared.identity.cookieFor('0003', 'SUPER_ADMIN')};
  const call = (who, method, path, json) => worker.fetch(new Request(ORIGIN + path, {
    method, redirect: 'manual', headers: {cookie: cookies[who], ...(json ? {'content-type': 'application/json'} : {})}, body: json ? JSON.stringify(json) : undefined
  }), shared.env);
  const sql = shared.env.DB.sqlite;
  const count = (table, id) => sql.prepare(table === 'grok_questions'
    ? 'SELECT COUNT(*) n FROM grok_questions WHERE task_id IN (SELECT id FROM grok_tasks WHERE product_id=?)'
    : `SELECT COUNT(*) n FROM ${table} WHERE product_id=?`).get(id).n;
  // A product with data in every table it owns, then deleted (into the trash).
  const filled = async (body = product) => {
    const created = (await (await call('user', 'POST', '/api/tracked', body)).json()).product;
    sql.exec('DELETE FROM search_cache; UPDATE upstream_state SET last_request_at=0, blocked_until=0');
    assert.equal((await call('user', 'POST', `/api/tracked/${created.id}/run`)).status, 200);
    assert.equal((await call('user', 'PUT', `/api/tracked/${created.id}/judgments`, {source: 'momo', listingKey: 'A3', verdict: 'same'})).status, 200);
    const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);
    assert.equal((await call('user', 'POST', `/api/tracked/${created.id}/manual`, {platform: 'shopee', seller: '示範店', price: 250, checkedAt: today})).status, 201);
    const now = new Date().toISOString();
    const task = 'task-' + created.id;
    const run = sql.prepare('SELECT run_id FROM latest_candidates WHERE product_id=? LIMIT 1').get(created.id).run_id;
    // V1.14.0 起不再寫入，但舊資料還在，永久刪除時仍要一起刪
    sql.prepare("INSERT INTO group_summaries VALUES (?,?,'same','同規格',1,250,250,250)").run(run, created.id);
    sql.prepare(`INSERT INTO grok_tasks (id,kind,product_id,status,event_id,event_json,conditions_json,created_at,created_by,updated_at) VALUES (?,'judge',?,'completed',?,'{}','{}',?,'emp-0001',?)`).run(task, created.id, 'ev-' + task, now, now);
    sql.prepare(`INSERT INTO grok_task_items (task_id,product_id,source,listing_key,run_id,snapshot_json,status) VALUES (?,?,'momo','A1',?,'{}','answered')`).run(task, created.id, run);
    sql.prepare(`INSERT INTO grok_questions (id,task_id,question,options_json,created_at) VALUES (?,?,'?','[]',?)`).run('q-' + task, task, now);
    const current = (await (await call('user', 'GET', `/api/tracked/${created.id}`)).json()).product;
    assert.equal((await call('user', 'DELETE', `/api/tracked/${created.id}?revision=${current.revision}`)).status, 200);
    for (const table of OWN_TABLES) assert(count(table, created.id) > 0, table);
    return created.id;
  };
  return {...shared, call, sql, count, filled};
}

test('垃圾桶：一般使用者 403；管理員看得到刪除者與剩下天數，/api/me 回報是否管理員', async t => {
  const a = await setup(t);
  const id = await a.filled();
  assert.equal((await (await a.call('user', 'GET', '/api/me')).json()).isAdmin, false);
  assert.equal((await (await a.call('admin', 'GET', '/api/me')).json()).isAdmin, true);
  for (const [method, path] of [['GET', '/api/trash'], ['POST', `/api/trash/${id}/restore`], ['DELETE', `/api/trash/${id}`]]) {
    assert.equal((await a.call('user', method, path, method === 'POST' ? {} : undefined)).status, 403, `${method} ${path}`);
  }
  const listed = (await (await a.call('owner', 'GET', '/api/trash')).json());
  assert.equal(listed.days, 30);
  assert.deepEqual(listed.products.map(p => [p.id, p.name, p.deletedBy, p.daysLeft]), [[id, product.name, '測試員工', 30]]);
  // 垃圾桶裡的商品不在追蹤清單
  assert.equal((await (await a.call('user', 'GET', '/api/tracked')).json()).products.length, 0);
});

test('救回：資料都在、恢復成停用；已有相同商品時先提醒，確認後才救回', async t => {
  const a = await setup(t);
  const id = await a.filled();
  const again = (await (await a.call('user', 'POST', '/api/tracked', product)).json()).product;
  const warned = await a.call('admin', 'POST', `/api/trash/${id}/restore`, {});
  assert.equal(warned.status, 409);
  assert.deepEqual(await warned.json().then(x => [x.code, x.duplicate.id]), ['DUPLICATE', again.id]);
  assert(a.sql.prepare('SELECT deleted_at FROM tracked_products WHERE id=?').get(id).deleted_at);
  assert.equal((await a.call('admin', 'POST', `/api/trash/${id}/restore`, {confirmDuplicate: true})).status, 200);
  const row = a.sql.prepare('SELECT deleted_at, active FROM tracked_products WHERE id=?').get(id);
  assert.deepEqual([row.deleted_at, row.active], [null, 0]);
  for (const table of OWN_TABLES) assert(a.count(table, id) > 0, table);
  const detail = await (await a.call('user', 'GET', `/api/tracked/${id}`)).json();
  assert.equal(detail.product.active, false);
  assert.equal((await a.call('admin', 'POST', `/api/trash/${id}/restore`, {})).status, 404);   // 已不在垃圾桶
  assert.equal(a.sql.prepare("SELECT actor_employee_id FROM audit_log WHERE action='tracked.restore'").get().actor_employee_id, 'emp-0002');
});

test('救回：CY Web 品號已由另一件追蹤時不能救回（一個品號只對應一件）；垃圾桶裡的不佔用品號', async t => {
  const a = await setup(t);
  a.cyweb.set('C-1', {prices: {1: 300, 2: 300}});   // momo 有售價才會查 momo（下面判讀 momo 的候選）
  const id = await a.filled({...product, cywebItemNo: 'C-1'});
  const other = await a.call('user', 'POST', '/api/tracked', {...product, name: '新的一件', cywebItemNo: 'C-1'});
  assert.equal(other.status, 201);   // 在垃圾桶裡的商品不佔用品號
  const blocked = await a.call('admin', 'POST', `/api/trash/${id}/restore`, {confirmDuplicate: true});
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).code, 'CYWEB_ITEM_TAKEN');
  assert(a.sql.prepare('SELECT deleted_at FROM tracked_products WHERE id=?').get(id).deleted_at);
});

test('立即永久刪除：商品自己的資料一起刪，共用的規格設定、快取和操作紀錄保留', async t => {
  const a = await setup(t);
  const id = await a.filled();
  const keep = await a.filled({...product, name: '另一件', model: '1530-1', keyword: '3M 1530-1'});
  a.sql.prepare(`INSERT INTO listing_classifications (source,listing_key,decision,updated_at,updated_by) VALUES ('momo','A1','exclude',?,'emp-0001')`).run(new Date().toISOString());
  const audits = a.sql.prepare('SELECT COUNT(*) n FROM audit_log').get().n;
  assert.equal((await a.call('admin', 'DELETE', `/api/trash/${id}`)).status, 200);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM tracked_products WHERE id=?').get(id).n, 0);
  for (const table of OWN_TABLES) assert.equal(a.count(table, id), 0, table);
  for (const table of OWN_TABLES) assert(a.count(table, keep) > 0, 'other product ' + table);   // 別的商品不受影響
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM listing_classifications').get().n, 1);
  assert(a.sql.prepare('SELECT COUNT(*) n FROM search_cache').get().n > 0);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM audit_log').get().n, audits + 1);
  const purge = a.sql.prepare("SELECT * FROM audit_log WHERE action='tracked.purge'").get();
  assert.deepEqual([purge.actor_employee_id, JSON.parse(purge.after_json).reason], ['emp-0002', 'manual']);
  assert.equal((await a.call('admin', 'DELETE', `/api/trash/${id}`)).status, 404);
  const entry = (await (await a.call('user', 'GET', '/api/audit')).json()).entries.find(e => e.action === 'tracked.purge');
  assert.equal(entry.detail, '3M 紙膠帶 半吋 12入（1530-0）· 管理員從垃圾桶永久刪除');
});

test('到期清除：超過 30 天的才刪，以系統身分記錄；還沒到期、已救回的不動', async t => {
  const a = await setup(t);
  const old = await a.filled();
  const fresh = await a.filled({...product, name: '新刪的', model: '1530-1', keyword: '3M 1530-1'});
  const expired = new Date(Date.now() - 31 * DAY).toISOString();
  a.sql.prepare('UPDATE tracked_products SET deleted_at=? WHERE id=?').run(expired, old);
  assert.deepEqual(await purgeExpired(a.env), [old]);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM tracked_products WHERE id=?').get(old).n, 0);
  for (const table of OWN_TABLES) assert.equal(a.count(table, old), 0, table);
  assert(a.sql.prepare('SELECT deleted_at FROM tracked_products WHERE id=?').get(fresh).deleted_at);
  const purge = a.sql.prepare("SELECT actor_employee_id, actor_name, after_json FROM audit_log WHERE action='tracked.purge'").get();
  assert.deepEqual([purge.actor_employee_id, purge.actor_name, JSON.parse(purge.after_json).reason], ['system', '系統（到期清除）', 'expired']);
  assert.deepEqual(await purgeExpired(a.env), []);
  // 排程同時跑查價和到期清除
  await worker.scheduled({scheduledTime: Date.parse('2026-12-26T10:00:00Z')}, a.env, {waitUntil: promise => promise});
});

test('永久刪除時剛好在查價：查價結果不會寫回已刪除的商品', async t => {
  const a = await setup(t);
  const id = await a.filled();
  // 刪除前先取得商品資料，模擬查價已經開始；查價寫入時商品已被永久刪除。
  const row = a.sql.prepare('SELECT * FROM tracked_products WHERE id=?').get(id);
  const {runTracked} = await import('../src/tracking-run.js');
  a.sql.prepare('UPDATE tracked_products SET deleted_at=NULL WHERE id=?').run(id);
  const pending = runTracked(a.env, row, 'manual', {actor: {employeeId: 'emp-0001', displayName: '測試員工'}});
  a.sql.prepare("UPDATE tracked_products SET deleted_at=? WHERE id=?").run(new Date().toISOString(), id);
  assert.equal((await a.call('admin', 'DELETE', `/api/trash/${id}`)).status, 200);
  await assert.rejects(pending);
  for (const table of OWN_TABLES) assert.equal(a.count(table, id), 0, table);
});
