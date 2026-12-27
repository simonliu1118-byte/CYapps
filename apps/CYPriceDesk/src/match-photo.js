// 給 GPT 看的商品照：GPT 開不了要登入的網址，所以每次送工作時簽一個短期網址。一個網址只對應一件商品目前的一張小圖，
// 時間過了、照片換了或商品刪了就打不開；看不到其他任何資料。照片一樣每次向 CY Web 讀，不存。
import {readToken, signToken, vaultReady} from './vault.js';
import {readCywebPhoto} from './cyweb.js';

const PREFIX = '/match-photo/', LIFETIME_MS = 3 * 3600 * 1000;
export const isMatchPhotoPath = pathname => pathname.startsWith(PREFIX);

export const matchPhotoUrl = async (env, productId, photoId, now) =>
  `${env.CYPD_PUBLIC_ORIGIN}${PREFIX}${await signToken(env, [productId, photoId, now + LIFETIME_MS])}.jpg`;

const answer = (status, body = null, type = 'text/plain; charset=utf-8') => new Response(body, {status, headers: {
  'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'x-robots-tag': 'noindex', 'strict-transport-security': 'max-age=31536000'}});

export async function handleMatchPhoto(request, env, pathname, now = Date.now()) {
  if (request.method !== 'GET' || !vaultReady(env)) return answer(404, 'Not found');
  const claim = await readToken(env, pathname.slice(PREFIX.length).replace(/\.jpg$/, ''));
  if (!Array.isArray(claim) || !(claim[2] > now)) return answer(404, 'Not found');
  const row = await env.DB.prepare('SELECT cyweb_item_no FROM tracked_products WHERE id=? AND cyweb_photo_id=? AND deleted_at IS NULL').bind(claim[0], claim[1]).first();
  if (!row) return answer(404, 'Not found');
  const photo = await readCywebPhoto(env, row.cyweb_item_no, claim[1]);
  return photo.status === 'ok' ? answer(200, photo.bytes, 'image/jpeg') : answer(photo.status === 'none' ? 404 : 503, 'Not available');
}
