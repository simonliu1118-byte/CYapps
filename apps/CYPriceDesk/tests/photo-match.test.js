// 看圖判斷的分組規則（V1.17.0）。標題都是固定樣本，不連任何網站，也不問 GPT：GPT 的回答直接寫進假資料庫。
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {contentOf, conversionOf} from '../public/compare.js';
import {groupCandidate, matchKey, standardOf} from '../src/photo-match.js';
import {groupListing} from '../src/grouping.js';
import {specConflict, specsOf} from '../src/specs.js';
import {runTracked} from '../src/tracking-run.js';
import {createTestEnv} from './support/env.js';
import {installFakeFetcher} from './support/fake-fetcher.js';

const product = (name, more = {}) => ({name, model: '', attributes: {}, packageQuantity: 1, packageUnit: '盒', ...more});
const glove = product('<停售>勤達 PVC無粉手套(M)');
const conflicts = (name, title, more) => specConflict(product(name, more), title);

test('尺寸：手套 M 和 L 不混；標題同時列好幾種而包含我們的不算不同', () => {
  for (const title of ['【勤達】PVC無粉手套 - S M L XL (100入/盒)', '【勤達】PVC無粉手套(S、M-、L、XL) -SGS檢測100入/盒', '多倍 乳膠檢診手套 S/M/L/XL 100pcsX10盒',
    'PROTOS XS.S.M.L.XL', '手套 S~XL', '手套【M號7.5克】12吋(30cm)加長型', '勤達 PVC無粉手套 100入/盒', 'I-M 愛民 3M L型 手套 50L']) assert.equal(specConflict(glove, title), '', title);
  assert.equal(specConflict(glove, '勤達 PVC無粉手套S/L/XL(100支/盒)'), '尺寸不同：我們是 M，標題寫 S、L、XL');
  assert.equal(specConflict(glove, '箱購便宜-共10盒【勤達】L號-PVC無粉手套100入/盒'), '尺寸不同：我們是 M，標題寫 L');
  assert.equal(conflicts('手套(XXL)', '手套 2XL'), '');
});

test('號數、長寬、碼數、重量、容量：只挑明確不同的，單位不同也比得出來', () => {
  const same = [['夾鏈袋#6', 'PE 夾鏈袋 6號 12x17cm 100入'], ['志遠拔罐杯#7', '神農氏 拔罐杯 1號-7號 拔罐器杯子'], ['志遠拔罐杯#7', '可加購1-8號拔罐杯'], ['志遠拔罐杯#7', '拔罐杯 神農氏 7種規格'],
    ['敷料布13cm*1000碼', '敷料布 13cm/15cm 100碼/1000碼 舒柔墊布'], ['普通棉棒6"(100支入)', '棉棒 15cm 100支'], ['3M 通氣紙膠 1530-0 半吋 24捲原盒', '3M 1/2吋 通氣膠帶 1.25cmX9.1m'],
    ['彈性繃帶A級7cm', '彈性繃帶 3吋'], ['大棉球380g', '未消毒棉球 (小/中/大) 380G'], ['活絡精油膏450ml', '精油膏 0.45公升'], ['藥粉匙2g <#3.#4大藥粉罐用>', '藥粉匙 2g 5號'], ['原木S形刮痧板', '刮痧板 L']];
  for (const [ours, title] of same) assert.equal(conflicts(ours, title), '', `${ours} / ${title}`);
  const different = [['夾鏈袋#6', 'PE透明夾鏈袋 8~9號', '號數不同：我們是 6 號，標題寫 8 號、9 號'], ['夾鏈袋#6', 'PE 夾鏈袋 0號 4x6cm', '號數不同：我們是 6 號，標題寫 0 號'],
    ['敷料布13cm*1000碼', '敷料布 13cm 100碼', '長度不同：我們是 1000 碼，標題寫 100 碼'], ['洞巾-綠 30*30cm(500張)', '十字洞巾【40公分10包批發】', '尺寸不同：我們是 30 公分，標題寫 40 公分'],
    ['厚不織布切片12*15cm(50片)', '不織布 12x17cm', '尺寸不同：我們是 12 公分、15 公分，標題寫 12 公分、17 公分'], ['大棉球380g', '棉球 450g', '重量不同：我們是 380 公克，標題寫 450 公克'],
    ['活絡精油膏450ml', '活力龍 活絡精油膏 50ml', '容量不同：我們是 450 毫升，標題寫 50 毫升']];
  for (const [ours, title, reason] of different) assert.equal(conflicts(ours, title), reason);
});

test('人填的規格屬性優先於品名帶出來的', () => {
  assert.deepEqual(specsOf(product('護膝(L)', {attributes: {尺寸: 'M'}})).size, ['M']);
  assert.deepEqual(specsOf(product('護膝(L) 7cm', {attributes: {尺寸: 'M'}})).cm, [7]);
});

test('每盒幾片：沒填規格屬性時從品名帶出來；寫了兩種或就是包裝單位時不猜', () => {
  const named = p => contentOf(p, {named: true});
  assert.equal(contentOf(product('BD酒精棉片(100入)')), null, '只看品名的換算不影響原本的比價');
  assert.deepEqual(named(product('BD酒精棉片(100入)')), {quantity: 100, unit: '入', label: '入'});
  assert.deepEqual(named(product('床巾-白 180cm*80cm(厚40g/50張)')).quantity, 50);
  assert.deepEqual(named(product('酒精棉片(200入)', {attributes: {入數: '150片'}})).quantity, 150);
  assert.equal(named(product('棉片 100入 50片')), null);
  assert.equal(named(product('棉片 100入', {packageQuantity: 100, packageUnit: '入'})), null);
  assert.equal(contentOf(product('針灸大成', {packageUnit: '本'})), null);
});

const IMG = 'https://img.example.test/1.jpg', PHOTO = 'aaaaaaaa-0000-4000-8000-000000000001';
const at = (title, more = {}) => ({source: 'shopee', key: 'k1', title, image: IMG, ...more});
const answer = (p, listing, more = {}) => ({photoId: PHOTO, byListing: new Map([[matchKey(listing.source, listing.key), {verdict: 'same', confident: 1, units: 1, content: null, spec: '', reason: '',
  title_snapshot: listing.title, image_snapshot: listing.image, standard_snapshot: standardOf(p), photo_id: PHOTO, ...more}]])});
const none = {photoId: PHOTO, byListing: new Map()};
const grouped = (p, listing, matches, {judgment, flags} = {}) => { const r = groupCandidate(p, listing, judgment, flags, matches); return [r.group, r.reason]; };

test('沒有啟用時和原本一模一樣；人的判斷永遠優先', () => {
  const l = at('【勤達】PVC無粉手套 L號');
  assert.deepEqual(groupCandidate(glove, l, undefined, {wide: true}, null), groupListing(glove, l.title, undefined, {wide: true}));
  const judged = verdict => ({judgment: {verdict, titleSnapshot: l.title, packageQuantity: 2, packageUnit: '盒'}});
  assert.equal(grouped(glove, l, none, judged('same'))[0], 'same');
  assert.equal(grouped(glove, l, answer(glove, l), judged('not_same'))[0], 'excluded');
  assert.equal(grouped(glove, l, answer(glove, l), judged('own'))[0], 'own');
});

test('還沒看圖：文字明顯不同的直接不相關，沒有圖的請人看，其他等看圖', () => {
  assert.deepEqual(grouped(glove, at('勤達手套 L號'), none), ['unrelated', '尺寸不同：我們是 M，標題寫 L']);
  assert.deepEqual(grouped(glove, at('勤達手套 M號'), none), ['waiting', '等看圖判斷']);
  assert.deepEqual(grouped(glove, at('勤達手套 M號'), none, {flags: {wide: true}}), ['waiting', '等看圖判斷']);
  assert.equal(grouped(glove, at('勤達手套 M號', {image: ''}), none)[0], 'pending');
  const tape = product('3M 通氣紙膠 1530-0 半吋', {model: '1530-0'});
  assert.deepEqual(grouped(tape, at('3M 膠帶 1530-1'), none), ['unrelated', '標題寫的型號不同']);
});

test('看圖結果：有把握的直接分，沒把握的待確認', () => {
  const l = at('勤達手套 M號 100入/盒');
  assert.deepEqual(grouped(glove, l, answer(glove, l)), ['same', '看圖確認是同一件']);
  assert.deepEqual(grouped(glove, l, answer(glove, l, {verdict: 'different', reason: '牌子不同'})), ['unrelated', '看圖判斷不是同一件：牌子不同']);
  assert.deepEqual(grouped(glove, l, answer(glove, l, {verdict: 'different', confident: 0})), ['pending', '看圖還不能確定']);
  assert.deepEqual(grouped(glove, l, answer(glove, l, {confident: 0, reason: '圖太小'})), ['pending', '看圖還不能確定：圖太小']);
  assert.equal(grouped(glove, l, answer(glove, l, {verdict: 'unclear'}))[0], 'pending');
  assert.equal(grouped(glove, l, answer(glove, l), {flags: {wide: true}})[0], 'same');
  assert.match(grouped(glove, l, answer(glove, l), {flags: {maybeOwn: true}})[1], /自己的賣場/);
  assert.match(grouped(glove, l, answer(glove, l), {flags: {recheck: true}})[1], /以前判斷過/);
});

test('標題、圖片、我們的商品照或我們的規格一變，就回到等看圖', () => {
  const l = at('勤達手套 M號'), stale = [{title_snapshot: '勤達手套'}, {image_snapshot: 'https://img.example.test/2.jpg'}, {photo_id: 'old'}, {standard_snapshot: standardOf({...glove, name: '勤達手套(S)'})}];
  for (const more of stale) assert.equal(grouped(glove, l, answer(glove, l, more))[0], 'waiting', JSON.stringify(more));
  assert.equal(grouped(glove, l, answer(glove, l))[0], 'same');
});

test('同一件之後再核對數量和尺寸：好幾盒的算其他包裝並換算，對不起來的請人看', () => {
  const pads = product('BD酒精棉片(100入)'), l = at('BD 酒精棉片 100片 x 5盒');
  const five = groupCandidate(pads, l, undefined, {}, answer(pads, l, {units: 5, content: 100}));
  assert.deepEqual([five.group, five.boxCount, five.contentQuantity], ['other', 5, 100]);
  assert.equal(conversionOf(pads, {price: 500, quantity: five.quantity, unit: five.unit, boxCount: five.boxCount, contentQuantity: five.contentQuantity}).price, 100);
  assert.equal(grouped(pads, l, answer(pads, l, {units: 1}))[1], '圖片看起來是同一件，但標題寫 5 盒，看圖讀到 1 盒');
  assert.equal(grouped(pads, l, answer(pads, l, {units: null}))[0], 'pending');

  const big = at('BD 酒精棉片 200片/盒');
  const twice = groupCandidate(pads, big, undefined, {}, answer(pads, big, {content: 200}));
  assert.equal(conversionOf(pads, {price: 180, quantity: twice.quantity, unit: twice.unit, boxCount: twice.boxCount, contentQuantity: twice.contentQuantity}).price, 90);
  assert.equal(grouped(pads, big, answer(pads, big, {units: null}))[0], 'same');                 // 什麼都沒讀到、標題也沒寫好幾盒

  const roll = product('3M 通氣紙膠 半吋 24捲原盒', {packageQuantity: 24, packageUnit: '捲'}), one = at('3M 半吋 紙膠');
  assert.equal(grouped(roll, one, answer(roll, one, {units: 24}))[0], 'same');
  assert.equal(grouped(roll, one, answer(roll, one, {units: null}))[0], 'pending');
  assert.equal(grouped(roll, one, answer(roll, one, {units: 1}))[0], 'other');

  const plain = at('勤達手套'), bandage = product('彈性繃帶7cm', {packageUnit: '包'}), near = at('彈性繃帶 7.5cm');
  assert.equal(grouped(glove, plain, answer(glove, plain, {spec: 'L'}))[1], '圖片看起來是同一件，但尺寸不同：我們是 M，看圖讀到 L');
  assert.equal(grouped(bandage, near, none)[0], 'waiting');                                      // 差一點點不靠文字刪掉
  assert.equal(grouped(bandage, near, answer(bandage, near))[0], 'pending');                      // 但也不直接計入
});

// ---- 整條路：查價、重新分組、人工判斷、永久刪除 ----
const input = {name: '勤達手套(M)', model: '', attributes: {}, packageQuantity: 1, packageUnit: '盒', cywebItemNo: 'A-1', keyword: '勤達手套'};
const RESULTS = [{title: '勤達手套 M號 甲', price: 100, image: IMG}, {title: '勤達手套 L號 乙', price: 90, image: IMG}];
async function setup({on = true, photoId = PHOTO} = {}) {
  const shared = createTestEnv(), cookie = shared.identity.cookieFor('0001', 'ADMIN'), sql = shared.env.DB.sqlite, fetcher = installFakeFetcher();
  const shopee = RESULTS.map((r, i) => ({...r, url: `https://shopee.tw/product/1/${i + 1}`, merchant: `店${i + 1}`}));
  fetcher.respond = ({path}) => path === '/v1/momo' ? {status: 'no_match', raw_count: 0, results: []}
    : {status: 'ok', markets: {shopee: {status: 'ok', results: shopee}, coupang: {status: 'no_match', results: []}}};
  const call = async (method, path, body) => { const r = await worker.fetch(new Request('https://pricedesk.test' + path, {method, headers: {cookie, 'content-type': 'application/json'}, body: body && JSON.stringify(body)}), shared.env); return r.json(); };
  shared.cyweb.set('A-1', {prices: {1: 120}, photoId});
  if (on) sql.exec("INSERT INTO app_settings (key,value,updated_at,updated_by) VALUES ('photo_matching','on','2026-12-28T00:00:00Z','0001')");
  const {product: p} = await call('POST', '/api/tracked', input);
  const check = () => runTracked(shared.env, sql.prepare('SELECT * FROM tracked_products').get(), 'manual');
  await check();
  const rows = () => sql.prepare('SELECT * FROM latest_candidates ORDER BY title').all();
  const save = (row, more = {}) => {
    const m = {verdict: 'same', confident: 1, units: 1, spec: '', ...more};
    sql.prepare(`INSERT OR REPLACE INTO listing_matches (product_id,source,listing_key,verdict,confident,units,spec,title_snapshot,image_snapshot,standard_snapshot,photo_id,judged_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,'2026-12-28T00:00:00Z')`).run(p.id, row.source, row.listing_key, m.verdict, m.confident, m.units, m.spec, row.title, row.image, standardOf(input), PHOTO);
  };
  return {...shared, sql, call, p, check, rows, save, groups: () => rows().map(r => r.grp).join()};
}

test('查價：預設不啟用、或沒有商品照時，照原本的規則', async () => {
  for (const options of [{on: false}, {photoId: null}]) assert.equal((await setup(options)).groups(), 'pending,pending');
});

test('查價到比價：等看圖的不計入也不算待確認，看過的直接計入；改規格和人工判斷都接得上', async () => {
  const a = await setup();
  const listed = async () => (await a.call('GET', '/api/tracked')).products[0];
  assert.equal(a.groups(), 'unrelated,waiting');
  assert.deepEqual([(await listed()).pendingCount, (await listed()).platforms.shopee.count], [0, 0]);
  assert.equal((await a.call('GET', '/api/pending')).count, 0);

  const mine = a.rows()[1];
  a.save(mine);
  await a.check();
  assert.equal(a.groups(), 'unrelated,same');
  assert.equal((await listed()).platforms.shopee.count, 1);

  // 人說不是，取消後回到看圖的結果
  const target = {source: mine.source, listingKey: mine.listing_key};
  assert.equal((await a.call('PUT', `/api/tracked/${a.p.id}/judgments`, {...target, verdict: 'not_same'})).group, 'excluded');
  assert.equal((await a.call('DELETE', `/api/tracked/${a.p.id}/judgments?source=${mine.source}&listingKey=${encodeURIComponent(mine.listing_key)}`)).group, 'same');

  // 改成 L：原本的看圖結果不再採用，兩筆對調
  const edited = await a.call('PUT', `/api/tracked/${a.p.id}`, {...input, name: '勤達手套(L)', revision: (await listed()).revision});
  assert.equal(edited.product.name, '勤達手套(L)');
  assert.equal(a.groups(), 'waiting,unrelated');
});

test('換品號時用新品號的商品照重新分組；永久刪除商品時看圖結果一起刪', async () => {
  const a = await setup();
  a.save(a.rows()[1]);
  await a.check();
  a.cyweb.set('B-2', {prices: {1: 120}, photoId: 'bbbbbbbb-0000-4000-8000-000000000002'});
  await a.call('PUT', `/api/tracked/${a.p.id}`, {...input, cywebItemNo: 'B-2', revision: 1});
  assert.equal(a.groups(), 'unrelated,waiting');

  await a.call('DELETE', `/api/tracked/${a.p.id}?revision=2`);
  await a.call('DELETE', `/api/trash/${a.p.id}`);
  assert.equal(a.sql.prepare('SELECT COUNT(*) n FROM listing_matches').get().n, 0);
});
