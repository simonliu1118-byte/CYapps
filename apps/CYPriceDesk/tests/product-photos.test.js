// 商品照（V1.16.0）：封面照編號跟著售價一起記下，小圖只在登入後經 private Service Binding 讀，本 App 不存照片。
import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../src/index.js';
import {runTracked} from '../src/tracking-run.js';
import {createTestEnv} from './support/env.js';
import {installFakeFetcher} from './support/fake-fetcher.js';

const ORIGIN = 'https://pricedesk.test';
const PHOTO = {a: 'aaaaaaaa-0000-4000-8000-000000000001', b: 'bbbbbbbb-0000-4000-8000-000000000002'};
const JPEG = {a: Uint8Array.from([0xff, 0xd8, 0xff, 1]), b: Uint8Array.from([0xff, 0xd8, 0xff, 2])};
const input = {name: '乳膠手套 M', model: '', attributes: {}, packageQuantity: 100, packageUnit: '片', cywebItemNo: 'A-1', keyword: '乳膠手套 M'};

async function setup(photoId = null) {
  const shared = createTestEnv(), cookie = shared.identity.cookieFor('0001');
  const fetcher = installFakeFetcher();
  fetcher.respond = ({path}) => path === '/v1/momo' ? {status: 'no_match', raw_count: 0, results: []}
    : {status: 'no_match', markets: {shopee: {status: 'no_match', results: []}, coupang: {status: 'no_match', results: []}}};
  const call = (method, path, body, signedIn = true) => worker.fetch(new Request(ORIGIN + path, {method, redirect: 'manual',
    headers: {...(signedIn ? {cookie} : {}), ...(body ? {'content-type': 'application/json'} : {})}, body: body ? JSON.stringify(body) : undefined}), shared.env);
  shared.cyweb.photos.set(PHOTO.a, JPEG.a).set(PHOTO.b, JPEG.b);
  shared.cyweb.set('A-1', {prices: {1: 120}, photoId});
  const product = (await (await call('POST', '/api/tracked', input)).json()).product;
  const cached = () => shared.env.DB.sqlite.prepare('SELECT cyweb_photo_id AS id FROM tracked_products WHERE id=?').get(product.id).id;
  return {...shared, call, product, cached, photo: (v = '', signedIn = true) => call('GET', `/api/tracked/${product.id}/photo${v && `?v=${v}`}`, null, signedIn)};
}

test('封面照編號：新增、列表、查價都會更新；讀不到 CY Web 時保留上次的', async () => {
  const a = await setup();
  assert.deepEqual([a.product.cyweb.photoId, a.cached()], ['', '']);
  const listed = async () => (await (await a.call('GET', '/api/tracked')).json()).products[0];

  a.cyweb.set('A-1', {prices: {1: 120}, photoId: PHOTO.a});            // 照片補上了，售價沒變
  assert.equal((await listed()).cyweb.photoId, PHOTO.a);
  assert.equal(a.cached(), PHOTO.a);

  a.cyweb.set('A-1', {prices: {1: 120}, photoId: PHOTO.b});            // 換照片，由查價帶回來
  await runTracked(a.env, a.env.DB.sqlite.prepare('SELECT * FROM tracked_products').get(), 'schedule');
  assert.equal(a.cached(), PHOTO.b);

  a.cyweb.down = true;
  assert.equal((await listed()).cyweb.photoId, PHOTO.b);
  a.cyweb.down = false;
  a.cyweb.set('A-1', {prices: {1: 120}});                             // 照片拿掉
  assert.equal((await listed()).cyweb.photoId, '');
  delete a.cyweb.items.get('A-1').photoId;                            // 還沒更新的 CY Web 不會給這個欄位
  assert.equal((await listed()).cyweb.photoId, '');
});

test('改品號：商品照跟著新品號，不留舊的', async () => {
  const a = await setup(PHOTO.a);
  a.cyweb.set('B-2', {prices: {1: 90}, photoId: PHOTO.b});
  const moved = (await (await a.call('PUT', `/api/tracked/${a.product.id}`, {...input, cywebItemNo: 'B-2', revision: 1})).json()).product;
  assert.equal(moved.cyweb.photoId, PHOTO.b);
  const none = (await (await a.call('PUT', `/api/tracked/${a.product.id}`, {...input, cywebItemNo: '', revision: 2})).json()).product;
  assert.equal(none.cyweb.photoId, '');
});

test('讀商品照：要登入；只給目前的封面照；沒有、換掉、讀不到各有說法', async () => {
  const a = await setup(PHOTO.a);
  assert.equal((await a.photo('', false)).status, 401);
  assert.deepEqual(a.cyweb.calls.filter(c => c[0] === 'getPhotoThumb'), []);

  const ok = await a.photo(PHOTO.a);
  assert.deepEqual([ok.status, ok.headers.get('content-type'), ok.headers.get('cache-control'), ok.headers.get('x-content-type-options')],
    [200, 'image/jpeg', 'private, max-age=86400', 'nosniff']);
  assert.deepEqual(new Uint8Array(await ok.arrayBuffer()), JPEG.a);
  // 網址上的編號不決定讀哪一張，只決定瀏覽器能不能留著
  const other = await a.photo(PHOTO.b);
  assert.equal(other.headers.get('cache-control'), 'no-store');
  assert.deepEqual(new Uint8Array(await other.arrayBuffer()), JPEG.a);

  a.cyweb.set('A-1', {prices: {1: 120}, photoId: PHOTO.b});            // 這裡還記著舊編號
  assert.equal((await a.photo(PHOTO.a)).status, 404);
  a.cyweb.down = true;
  assert.equal((await a.photo(PHOTO.a)).status, 503);
  a.cyweb.down = false;
  a.env.CYWEB = {getItemByNo: a.env.CYWEB.getItemByNo};                // 還沒更新的 CY Web 沒有讀照片的入口
  assert.equal((await a.photo(PHOTO.a)).status, 503);
  assert.equal((await a.call('GET', '/api/tracked/nope/photo')).status, 404);
});

test('沒有商品照的商品不去問 CY Web', async () => {
  const a = await setup();
  assert.equal((await a.photo()).status, 404);
  assert.deepEqual(a.cyweb.calls.filter(c => c[0] === 'getPhotoThumb'), []);
});
