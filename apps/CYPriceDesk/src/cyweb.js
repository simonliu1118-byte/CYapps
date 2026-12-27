// CY Web 連動（第一階段，使用者 2026-12-13）: 價格觀測室 reads the CY Web item and its 網路售價 by CY Web 品號 through the
// Service Binding `CYWEB` to CY Web's named entrypoint `PriceDeskReader` (RPC, no public URL). The selling price is edited
// only in CY Web; the my_price_* columns here are a cached copy with the time it was read, and every price check also
// keeps a snapshot of it (tracked_runs.my_prices_json). CY Web being unreachable never breaks a page: the cache is shown
// as 「暫時讀不到」. Platforms are mapped by CY Web platform id, never by name.
export const CYWEB_PLATFORM = {shopee: '1', momo: '2', coupang: '3'};
export const PLATFORM_OF_ID = Object.fromEntries(Object.entries(CYWEB_PLATFORM).map(([k, v]) => [v, k]));
const ITEM_NO = /^[\x21-\x7e]{1,64}$/;
const BATCH = 100;

export function normalizeItemNo(value) {
  const itemNo = String(value ?? '').trim();
  return ITEM_NO.test(itemNo) ? itemNo : '';
}
export const validItemNo = value => !String(value ?? '').trim() || Boolean(normalizeItemNo(value));

const reader = env => env.CYWEB && typeof env.CYWEB.getItemByNo === 'function' ? env.CYWEB : null;

const price = value => value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Math.round(Number(value) * 100) / 100;
// 網路價留空或填 0 意思一樣：這個平台不比價（使用者 2026-12-13）。0 在這裡一律當成沒有售價（null），
// 所以卡片、比價、快照、走勢圖和調價紀錄都用同一種說法「不比價」。
export const sellingPrice = value => { const p = price(value); return p !== null && p > 0 ? p : null; };
export const pricesOf = item => Object.fromEntries(Object.entries(CYWEB_PLATFORM).map(([p, id]) => [p, sellingPrice(item?.prices?.[id])]));
const cleanItem = item => item && typeof item === 'object' ? {
  itemNo: String(item.itemNo ?? ''), name: String(item.name ?? ''), spec: String(item.spec ?? ''), unit: String(item.unit ?? ''),
  active: item.active !== false, prices: pricesOf(item), photoId: String(item.photoId ?? '')   // '' = 沒有商品照（或 CY Web 還沒更新到會給照片的版本）
} : null;

/** One item: {status:'ok'|'not_found'|'unavailable', item}. */
export async function readCywebItem(env, itemNo) {
  const no = normalizeItemNo(itemNo), cyweb = reader(env);
  if (!no) return {status: 'not_found', item: null};
  if (!cyweb) return {status: 'unavailable', item: null};
  try {
    const item = cleanItem(await cyweb.getItemByNo(no));
    return item ? {status: 'ok', item} : {status: 'not_found', item: null};
  } catch { return {status: 'unavailable', item: null}; }
}

/** Many items: Map(itemNo → item) of those found, or null when CY Web cannot be read. */
export async function readCywebItems(env, itemNos) {
  const nos = [...new Set(itemNos.map(normalizeItemNo).filter(Boolean))], cyweb = reader(env);
  if (!nos.length) return new Map();
  if (!cyweb) return null;
  try {
    const found = new Map();
    for (let i = 0; i < nos.length; i += BATCH) {
      for (const raw of await cyweb.getItemsByNos(nos.slice(i, i + BATCH)) ?? []) {
        const item = cleanItem(raw);
        if (item) found.set(item.itemNo, item);
      }
    }
    return found;
  } catch { return null; }
}

/**
 * The small picture of the CY Web 封面照: {status:'ok', bytes} | {status:'none'} (no such photo, or it was replaced meanwhile) |
 * {status:'unavailable'}. CY Web answers only when `photoId` is the item's present cover, so no other photo can be read.
 */
export async function readCywebPhoto(env, itemNo, photoId) {
  const no = normalizeItemNo(itemNo), cyweb = reader(env);
  if (!no || !photoId) return {status: 'none'};
  if (!cyweb) return {status: 'unavailable'};
  try {
    const photo = await cyweb.getPhotoThumb(no, photoId);
    return photo?.photoId === photoId && photo.contentType === 'image/jpeg' && photo.bytes?.byteLength ? {status: 'ok', bytes: photo.bytes} : {status: 'none'};
  } catch { return {status: 'unavailable'}; }
}

/** CY Web 調價紀錄 for the three platforms, oldest first, or null when CY Web cannot be read. */
export async function readCywebPriceChanges(env, itemNo) {
  const no = normalizeItemNo(itemNo), cyweb = reader(env);
  if (!no) return [];
  if (!cyweb) return null;
  try {
    return (await cyweb.getPriceChanges(no) ?? [])
      .filter(c => PLATFORM_OF_ID[String(c.platformId)])
      .map(c => ({platform: PLATFORM_OF_ID[String(c.platformId)], at: String(c.at), actorName: c.actorName ? String(c.actorName) : '', oldPrice: sellingPrice(c.before), newPrice: sellingPrice(c.after)}))
      .filter(c => c.oldPrice !== c.newPrice);   // 留空改成 0（或反過來）在這裡不是調價
  } catch { return null; }
}

// What the cache becomes after a read. A product without 品號 has no own price and is not compared.
export function cacheFrom(itemNo, result, now) {
  if (!normalizeItemNo(itemNo)) return {prices: {shopee: null, momo: null, coupang: null}, status: '', active: null, syncedAt: null, photoId: ''};
  if (result.status === 'ok') return {prices: result.item.prices, status: result.item.active ? 'ok' : 'inactive', active: result.item.active, syncedAt: now, photoId: result.item.photoId};
  if (result.status === 'not_found') return {prices: {shopee: null, momo: null, coupang: null}, status: 'not_found', active: null, syncedAt: now, photoId: ''};
  return null; // unavailable: keep the last read prices and time
}

/** Updates the cached CY Web values. Not a user edit: the revision is not bumped (like a price check's run results). */
// Guarded by the 品號 that was read, so a 品號 changed meanwhile never gets another item's prices.
export const cacheStatement = (DB, id, itemNo, cache) => DB.prepare(`UPDATE tracked_products SET my_price_shopee=?,my_price_momo=?,my_price_coupang=?,
    cyweb_status=?,cyweb_synced_at=?,cyweb_photo_id=? WHERE id=? AND cyweb_item_no=? AND deleted_at IS NULL`)
  .bind(cache.prices.shopee, cache.prices.momo, cache.prices.coupang, cache.status, cache.syncedAt, cache.photoId, id, itemNo);

export const sameCache = (row, cache) => row.my_price_shopee === cache.prices.shopee && row.my_price_momo === cache.prices.momo
  && row.my_price_coupang === cache.prices.coupang && (row.cyweb_status ?? '') === cache.status && row.cyweb_photo_id === cache.photoId;

/**
 * Chart line of my own price: CY Web's 調價紀錄 per platform when it has one; otherwise (CY Web unreachable or no history)
 * the snapshots taken at each price check, one point whenever the value changed.
 */
export function myPriceChanges(history, snapshots) {
  const changes = [];
  for (const platform of Object.keys(CYWEB_PLATFORM)) {
    const own = (history ?? []).filter(c => c.platform === platform);
    if (own.length) { changes.push(...own.map(c => ({platform, at: c.at, newPrice: c.newPrice}))); continue; }
    let last;
    for (const s of snapshots) {
      const value = s.prices?.[platform] ?? null;
      if (value !== last && !(last === undefined && value === null)) changes.push({platform, at: s.at, newPrice: value});
      last = value;
    }
  }
  return changes.sort((a, b) => a.at.localeCompare(b.at));
}
