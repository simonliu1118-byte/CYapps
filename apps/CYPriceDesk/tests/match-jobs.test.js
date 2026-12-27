// 交給 GPT 看圖（V1.18.0）：連接、送出、收回、逾時、授權失效。Offhand 一律用假的，不連外。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import worker from '../src/index.js';
import {parseAnswers} from '../src/match-jobs.js';
import {seal, unseal} from '../src/vault.js';
import {createTestEnv} from './support/env.js';
import {installFakeOffhand} from './support/fake-offhand.js';

const PHOTO = 'aaaaaaaa-0000-4000-8000-000000000001', JPEG = new Uint8Array([255, 216, 255, 1, 2, 3]);
const START = Date.parse('2026-12-28T02:05:00Z');

async function setup({connect = true, mode = 'on', listings = 2} = {}) {
  const shared = createTestEnv(), {env, cyweb} = shared, sql = env.DB.sqlite, offhand = installFakeOffhand();
  Object.assign(env, {CYPD_VAULT_KEY: 'k'.repeat(64), CYPD_PUBLIC_ORIGIN: 'https://pricedesk.test'});
  const admin = shared.identity.cookieFor('0001', 'ADMIN'), user = shared.identity.cookieFor('0002');
  const raw = (method, path, body, cookie = admin) => worker.fetch(new Request('https://pricedesk.test' + path, {method, headers: {...(cookie ? {cookie} : {}), 'content-type': 'application/json'}, body: body && JSON.stringify(body)}), env);
  const call = async (...args) => { const r = await raw(...args); return {status: r.status, ...await r.json()}; };
  let clock = START;
  // 往後 n 個 10 分鐘，跑一次看圖的那一輪
  const tick = async (steps = 1) => { clock += steps * 600000; const real = Date.now; Date.now = () => clock; try { let done; worker.scheduled({scheduledTime: clock}, env, {waitUntil: p => { done = p; }}); await done; } finally { Date.now = real; } };
  cyweb.photos.set(PHOTO, JPEG);
  const add = async (itemNo, name, count) => {
    cyweb.set(itemNo, {prices: {1: 120}, photoId: PHOTO});
    const {product} = await call('POST', '/api/tracked', {name, model: '', attributes: {}, packageQuantity: 1, packageUnit: '盒', cywebItemNo: itemNo, keyword: name});
    for (let i = 1; i <= count; i++) sql.prepare(`INSERT INTO latest_candidates (product_id,source,listing_key,title,price,seller,url,image,grp,parsed_json,run_id) VALUES (?,'shopee',?,?,?,?,?,?,'pending','{}','run-1')`)
      .run(product.id, `${itemNo}-${i}`, `${name} 賣場${i}`, 100 + i, `店${i}`, `https://shopee.tw/product/1/${i}`, `https://img.example/${itemNo}-${i}.jpg`);
    return product;
  };
  const product = await add('A-1', '勤達手套(M)', listings);
  if (connect) {
    offhand.allowed = true;
    await call('POST', '/api/admin/matching/link');
    await call('POST', '/api/admin/matching/link/check');
    sql.exec('UPDATE service_credentials SET expires_at=' + (START + 5 * 3600000));
    if (mode !== 'off') await call('PUT', '/api/admin/matching', {mode, trial: ['A-1']});
  }
  return {...shared, sql, offhand, raw, call, tick, add, product, user, now: () => clock,
    groups: () => sql.prepare('SELECT grp FROM latest_candidates ORDER BY product_id, listing_key').all().map(r => r.grp).join(),
    link: () => sql.prepare("SELECT * FROM service_credentials WHERE name='offhand'").get()};
}
const using = (name, options, run) => test(name, async t => { const a = await setup(options); t.after(a.offhand.restore); await run(a); });

test('答案只收這一批的編號和固定格式；兩種說法等於沒答', () => {
  const note = ['先說一下：以下是結果', '1|same|sure|1|200|M|包裝相同', '- 2｜DIFFERENT｜sure｜?｜?｜?｜顏色|不同', '3|same|maybe|1|1|M|x', '4|same|sure|很多|1|M|x', '9|same|sure|1|1|M|不是這一批',
    '5|same|sure|1|?||甲', '5|different|sure|1|?||乙', '6|unclear|unsure||||', '7|same|sure|0|1||'].join('\n');
  const answers = parseAnswers(note, [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual([...answers.keys()], [1, 2, 6]);
  assert.deepEqual(answers.get(1), {verdict: 'same', confident: 1, units: 1, content: 200, spec: 'M', reason: '包裝相同'});
  assert.deepEqual(answers.get(2), {verdict: 'different', confident: 1, units: null, content: null, spec: '', reason: '顏色 不同'});
  assert.equal(parseAnswers(null, [1]).size, 0);
});

test('授權加密存放：換了金鑰或換了名稱都讀不回來', async () => {
  const env = {CYPD_VAULT_KEY: 'a'.repeat(64)}, text = await seal(env, 'offhand', {accessToken: 'secret-token'});
  assert.ok(!text.includes('secret-token'));
  assert.deepEqual(await unseal(env, 'offhand', text), {accessToken: 'secret-token'});
  assert.equal(await unseal({CYPD_VAULT_KEY: 'b'.repeat(64)}, 'offhand', text), null);
  assert.equal(await unseal(env, 'other', text), null);
});

using('連接：管理員按允許後才算連上，授權不會出現在回應和紀錄裡', {connect: false}, async a => {
  assert.equal((await a.call('GET', '/api/admin/matching', undefined, a.user)).status, 403);
  assert.equal((await a.call('PUT', '/api/admin/matching', {mode: 'on'})).error, '請先連接 GPT 再開啟');
  assert.equal((await a.call('POST', '/api/admin/matching/link')).link, 'https://offhandapp.com/device?code=ABCD');
  assert.equal((await a.call('POST', '/api/admin/matching/link/check')).state, 'waiting');
  assert.equal((await a.call('GET', '/api/admin/matching')).link.state, 'none');
  a.offhand.allowed = true;
  assert.equal((await a.call('POST', '/api/admin/matching/link/check')).state, 'connected');
  assert.deepEqual((await a.call('GET', '/api/admin/matching/agents')).agents.map(x => x.name), ['dot', 'chatgpt']);
  const view = await a.call('GET', '/api/admin/matching');
  assert.deepEqual([view.link.state, view.mode, view.agent], ['connected', 'off', 'dot']);
  const everything = JSON.stringify([view, a.sql.prepare('SELECT * FROM audit_log').all(), a.sql.prepare('SELECT * FROM service_credentials').all()]);
  for (const secret of ['access-1', 'refresh-1', 'device-1']) assert.ok(!everything.includes(secret));
  assert.deepEqual((await a.call('GET', '/api/audit')).entries.filter(e => e.action.startsWith('match.')).map(e => e.detail), ['已連接 Offhand']);

  assert.equal((await a.call('PUT', '/api/admin/matching', {mode: 'trial', trial: []})).error, '請先填要試跑的品號');
  assert.equal((await a.call('PUT', '/api/admin/matching', {mode: 'trial', trial: ['A-1', 'NOPE']})).error, '沒有追蹤這個品號：NOPE');
  const saved = await a.call('PUT', '/api/admin/matching', {mode: 'trial', trial: ['A-1'], agent: 'chatgpt'});
  assert.deepEqual([saved.mode, saved.agent, saved.trial], ['trial', 'chatgpt', [{itemNo: 'A-1', name: '勤達手套(M)', photo: true}]]);
  assert.equal((await a.call('DELETE', '/api/admin/matching/link')).link.state, 'none');
});

using('沒有加密金鑰時不能連接；沒連接時排程什麼都不做', {connect: false}, async a => {
  a.env.CYPD_VAULT_KEY = '';
  assert.equal((await a.call('POST', '/api/admin/matching/link')).status, 503);
  a.sql.exec("INSERT INTO app_settings VALUES ('photo_matching','on','2026-12-28T00:00:00Z','0001')");
  await a.tick();
  assert.equal(a.offhand.calls.length, 0);
  assert.equal(a.groups(), 'waiting,waiting');
});

using('整條路：送出、看圖、收回、計入比價；答案存下來不再問第二次', {}, async a => {
  await a.tick();
  assert.equal(a.groups(), 'waiting,waiting');
  const [task] = a.offhand.tasks;
  assert.equal(task.assignedTo, 'dot');
  assert.match(task.details, /我們的商品：「勤達手套\(M\)」，賣 1 盒/);
  assert.match(task.details, /1\. 蝦皮「勤達手套\(M\) 賣場1」\n賣場圖片：https:\/\/img\.example\/A-1-1\.jpg/);
  assert.doesNotMatch(task.details, /access-|120|101/);     // 沒有授權，也沒有我們的或賣場的價格

  // GPT 開得到商品照，不用登入；改過、過期或照片換掉的網址打不開
  const photo = new URL(task.details.match(/我們的商品照：(\S+)/)[1]);
  const open = async (path, at = a.now()) => { const real = Date.now; Date.now = () => at; try { return await a.raw('GET', path, undefined, ''); } finally { Date.now = real; } };
  const seen = await open(photo.pathname);
  assert.deepEqual([seen.status, seen.headers.get('content-type'), new Uint8Array(await seen.arrayBuffer())], [200, 'image/jpeg', JPEG]);
  assert.equal((await open(photo.pathname.replace(/.{8}\.jpg$/, 'AAAAAAAA.jpg'))).status, 404);
  assert.equal((await open(photo.pathname, a.now() + 4 * 3600000)).status, 404);

  await a.tick();
  assert.equal(a.offhand.tasks.length, 1);                 // 等答案的不重複送
  a.offhand.finish(task, '1|same|sure|1|?|M|包裝相同\n2|different|sure|?|?|?|顏色不同');
  await a.tick();
  assert.equal(a.groups(), 'same,unrelated');
  const [entry] = (await a.call('GET', '/api/audit')).entries;
  assert.deepEqual([entry.actor, entry.detail], ['系統（GPT 看圖）', '勤達手套(M) · 看了 2 筆：同一件 勤達手套(M) 賣場1；不同 勤達手套(M) 賣場2']);
  await a.tick();
  assert.equal(a.offhand.tasks.length, 1);

  // 商品照換了：馬上重新分組，再送一次
  a.sql.exec("UPDATE tracked_products SET cyweb_photo_id='bbbbbbbb-0000-4000-8000-000000000002'");
  await a.tick();
  assert.deepEqual([a.groups(), a.offhand.tasks.length, (await open(photo.pathname)).status], ['waiting,waiting', 2, 404]);

  // 關閉：不再送，等看圖的回到待確認
  await a.call('PUT', '/api/admin/matching', {mode: 'off'});
  await a.tick();
  assert.deepEqual([a.groups(), a.offhand.tasks.length], ['pending,pending', 2]);
});

using('人在等答案時判斷過的，不會被 GPT 的答案蓋掉', {}, async a => {
  await a.tick();
  await a.call('PUT', `/api/tracked/${a.product.id}/judgments`, {source: 'shopee', listingKey: 'A-1-1', verdict: 'not_same'});
  a.offhand.finish(a.offhand.tasks[0], '1|same|sure|1|?|M|x\n2|same|unsure|1|?|M|圖太小');
  await a.tick();
  assert.equal(a.groups(), 'excluded,pending');
});

using('試跑只看列出的商品', {mode: 'trial', listings: 3}, async a => {
  const other = await a.add('A-2', '勤達手套(L)', 4);
  await a.tick();
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM latest_candidates WHERE grp='waiting' AND product_id=?").get(other.id).n, 0);
  assert.deepEqual(a.offhand.tasks.map(t => t.title.replace(/ #.*/, '')), ['價格觀測室看圖比對 3 筆']);
});

using('一批最多 10 筆，可以有幾件商品，每件都附自己的商品照', {listings: 8}, async a => {
  await a.add('A-2', '勤達手套(L)', 4);
  await a.tick();
  assert.deepEqual(a.offhand.tasks.map(t => t.title.replace(/ #.*/, '')), ['價格觀測室看圖比對 10 筆', '價格觀測室看圖比對 2 筆']);
  assert.deepEqual(a.offhand.tasks.map(t => t.details.match(/我們的商品照：/g).length), [2, 1]);
  assert.ok(a.offhand.tasks.every(t => t.details.length <= 10000));
});

using('別筆有答、只有一筆一直沒答：送過三次就請人看', {}, async a => {
  for (let i = 0; i < 3; i++) {
    await a.tick();
    const task = a.offhand.tasks.at(-1), missed = Number(task.details.match(/(\d+)\. 蝦皮「勤達手套\(M\) 賣場2」/)[1]);
    a.offhand.finish(task, [1, 2].filter(n => n !== missed).map(n => `${n}|same|sure|1|?|M|x`).join('\n'));
    // 另一筆換了標題，下一批又會有它
    a.sql.prepare("UPDATE latest_candidates SET title=?, grp='waiting' WHERE listing_key='A-1-1'").run(`勤達手套(M) 新${i}`);
  }
  await a.tick();
  assert.deepEqual({...a.sql.prepare("SELECT verdict, reason FROM listing_matches WHERE listing_key='A-1-2'").get()}, {verdict: 'unclear', reason: '送出 3 次都沒有答案'});
  assert.equal(a.sql.prepare("SELECT grp FROM latest_candidates WHERE listing_key='A-1-2'").get().grp, 'pending');
});

using('兩小時沒回答：收掉那一批、告訴對方不用看，之後一次只試一批，不會變成待確認', {listings: 25}, async a => {
  await a.tick();
  assert.equal(a.offhand.tasks.length, 2);
  await a.tick(12);
  assert.ok(a.offhand.tasks.slice(0, 2).every(t => t.closedWith === '這一批已經收掉，不用再看。'));
  assert.equal(a.offhand.tasks.length, 3);
  await a.tick();
  assert.equal(a.offhand.tasks.length, 3);
  assert.equal((await a.call('GET', '/api/admin/matching')).lastAnswered, 0);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM listing_matches').get().n, 0);
});

using('送出時斷線：下一輪用批號找回來，不會送兩次', {}, async a => {
  a.offhand.dropAnswer = true;
  await a.tick();
  a.offhand.dropAnswer = false; a.offhand.stream = true;
  await a.tick();
  assert.equal(a.offhand.tasks.length, 1);
  a.offhand.finish(a.offhand.tasks[0], '1|same|sure|1|?|M|x\n2|same|sure|1|?|M|x');
  await a.tick();
  assert.equal(a.groups(), 'same,same');
});

using('授權快到期就換新；換不到就停下來，請管理員重新連接', {}, async a => {
  a.sql.exec('UPDATE service_credentials SET expires_at=' + (START + 600000));
  await a.tick();
  assert.deepEqual([a.offhand.renewals, a.offhand.tasks.length, a.link().state], [1, 1, 'connected']);
  a.offhand.refresh = 'changed-elsewhere';
  a.sql.exec('UPDATE service_credentials SET expires_at=0');
  await a.tick();
  assert.deepEqual([a.link().state, a.link().sealed], ['expired', '']);
  const before = a.offhand.calls.length;
  await a.tick();
  assert.equal(a.offhand.calls.length, before);
  assert.equal((await a.call('GET', '/api/admin/matching/agents')).error, '還沒有連接 GPT，或授權已經失效，請重新連接');
});

using('找不到指定的 GPT：不留批次，原因給管理員看；改對之後照常送', {}, async a => {
  await a.call('PUT', '/api/admin/matching', {agent: 'nobody'});
  await a.tick();
  assert.match((await a.call('GET', '/api/admin/matching')).link.problem, /No agent goes by nobody/);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM match_jobs').get().n, 0);
  await a.call('PUT', '/api/admin/matching', {agent: 'dot'});
  await a.tick();
  assert.deepEqual([(await a.call('GET', '/api/admin/matching')).link.problem, a.offhand.tasks.length], ['', 1]);
  a.offhand.down = true;                                    // 連不上：不出錯，等下一輪
  await a.tick();
  assert.equal(a.link().state, 'connected');
});

using('永久刪除商品：批次裡的賣場一起刪，晚到的答案不會再寫進來', {}, async a => {
  await a.tick();
  const [task] = a.offhand.tasks;
  await a.call('DELETE', `/api/tracked/${a.product.id}?revision=1`);
  await a.call('DELETE', `/api/trash/${a.product.id}`);
  a.offhand.finish(task, '1|same|sure|1|?|M|x');
  await a.tick();
  assert.deepEqual(['match_job_items', 'listing_matches'].map(t => a.sql.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n), [0, 0]);
  assert.equal(a.sql.prepare('SELECT status FROM match_jobs').get().status, 'missed');
});

using('看圖算進來的：兩張圖一起列出來核對，按過就不再列，按錯的可以改', {listings: 4}, async a => {
  const matched = () => a.call('GET', '/api/pending?view=matched');
  assert.deepEqual([(await matched()).count, (await matched()).listings], [0, []]);
  await a.tick();
  a.offhand.finish(a.offhand.tasks[0], '1|same|sure|1|?|M|盒子一樣\n2|same|sure|3|?|M|三盒一組\n3|same|unsure|1|?|M|太模糊\n4|different|sure|?|?|?|顏色不同');
  await a.tick();
  assert.equal(a.groups(), 'same,other,pending,unrelated');
  const {count, listings} = await matched(), [one, three] = listings;
  assert.deepEqual([count, (await a.call('GET', '/api/pending?view=groups')).matched], [2, 2]);
  assert.deepEqual([one.group, one.image, one.matchReason, one.product], ['same', 'https://img.example/A-1-1.jpg', '盒子一樣', {id: a.product.id, name: '勤達手套(M)', packageQuantity: 1, packageUnit: '盒', photoId: PHOTO}]);
  assert.deepEqual([three.group, three.parsed.quantity, three.parsed.unit], ['other', 3, '盒']);

  // 正確：記成人的判斷，分組和換算都不變
  const put = (c, body) => a.call('PUT', `/api/tracked/${a.product.id}/judgments`, {source: c.source, listingKey: c.listingKey, runId: c.runId, ...body});
  const {quantity, unit, boxCount, contentQuantity} = three.parsed;
  assert.equal((await put(three, {verdict: 'other_package', packageQuantity: quantity, packageUnit: unit, boxCount, contentQuantity})).group, 'other');
  assert.equal(JSON.parse(a.sql.prepare("SELECT parsed_json FROM latest_candidates WHERE listing_key='A-1-2'").get().parsed_json).boxCount, 3);
  assert.deepEqual((await matched()).listings.map(c => c.listingKey), ['A-1-1']);
  // 不對：馬上不計入，留下操作紀錄；反悔時恢復成看圖的結果，再列出來
  assert.equal((await put(one, {verdict: 'not_same'})).group, 'excluded');
  assert.equal((await matched()).count, 0);
  assert.equal(a.sql.prepare("SELECT COUNT(*) n FROM audit_log WHERE action='judgment.update'").get().n, 2);
  assert.equal((await a.call('DELETE', `/api/tracked/${a.product.id}/judgments?source=shopee&listingKey=A-1-1&runId=run-1`)).group, 'same');
  assert.equal((await matched()).count, 1);
  // 關閉看圖：分組回到原本的方式，這裡就沒有東西
  await a.call('PUT', '/api/admin/matching', {mode: 'off'});
  await a.tick();
  assert.equal((await matched()).count, 0);
});

test('部署：加密金鑰由部署流程自己產生，只在確定沒有時才產生，不經過 GitHub', () => {
  const workflow = fs.readFileSync(new URL('../../../.github/workflows/cypricedesk-deploy.yml', import.meta.url), 'utf8');
  const step = workflow.slice(workflow.indexOf('Create the vault key when missing'), workflow.indexOf('Verify live PriceDesk version'));
  assert.ok(step.indexOf('"CYPD_VAULT_KEY"') < step.indexOf('openssl rand'));
  assert.ok(step.indexOf('Secret list not readable') < step.indexOf('openssl rand'));
  const config = fs.readFileSync(new URL('../wrangler.template.jsonc', import.meta.url), 'utf8');
  assert.match(config, /"\/match-photo\/\*"/);
  assert.match(config, /"crons": \["\*\/5 \* \* \* \*"\]/);
});
