// 頁面核對價（V1.13.0，使用者 2026-12-14）：人在商品頁看到的現價比飛比準（飛比有時間差，多規格商品只給最低選項價）。
// 核對日起 30 天內取代飛比的價格算進比價；標「頁面上已沒有這個選項」的不計入。套用規則在 public/compare.js（withPageChecks）。
// PUT    /api/tracked/:id/page-checks {source, listingKey, runId, available, price, checkedOn, note} → 記下頁面價
// DELETE /api/tracked/:id/page-checks?source=&listingKey=                                         → 取消頁面價
import {ApiError, json, readBody} from './http.js';
import {auditStmt} from './audit.js';
import {PAGE_CHECK_DAYS, PLATFORMS, dayNumber, dayOf, listingId} from '../public/compare.js';

const toCheck = r => ({available: Boolean(r.available), price: r.price, searchPrice: r.search_price, checkedOn: r.checked_on, note: r.note,
  checkedAt: r.checked_at, checkedBy: r.checked_by});

// Map productId → Map listingId → check; one product when `productId` is given.
export async function pageChecks(DB, productId = null) {
  const rows = (await (productId
    ? DB.prepare('SELECT * FROM page_price_checks WHERE product_id=?').bind(productId)
    : DB.prepare('SELECT * FROM page_price_checks')).all()).results;
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.product_id)) by.set(r.product_id, new Map());
    by.get(r.product_id).set(listingId(r.source, r.listing_key), toCheck(r));
  }
  return by;
}

function validated(body, today) {
  const available = body.available !== false;
  let price = null;
  if (available) {
    price = Number(body.price);
    if (body.price === '' || body.price === null || body.price === undefined || !Number.isFinite(price) || price <= 0 || price > 1e9) throw new ApiError(400, '請填入頁面上的價格');
    price = Math.round(price * 100) / 100;
  }
  const checkedOn = String(body.checkedOn ?? today);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(checkedOn) || !Number.isFinite(dayNumber(checkedOn))) throw new ApiError(400, '核對日期格式不正確');
  if (checkedOn > today) throw new ApiError(400, '核對日期不能晚於今天');
  if (dayNumber(today) - dayNumber(checkedOn) > PAGE_CHECK_DAYS) throw new ApiError(400, `核對日期要在 ${PAGE_CHECK_DAYS} 天內`);
  const note = String(body.note ?? '').trim();
  if (note.length > 200) throw new ApiError(400, '備註請在 200 字內');
  return {available, price, checkedOn, note};
}

export async function handlePageChecks(request, url, DB, actor, product) {
  const method = request.method;
  const body = method === 'PUT' ? await readBody(request) : {source: url.searchParams.get('source'), listingKey: url.searchParams.get('listingKey')};
  if (!PLATFORMS.includes(body.source)) throw new ApiError(400, '不支援的查詢來源');
  const key = String(body.listingKey ?? '');
  const entity = `${product.id}:${body.source}:${key}`;
  const now = new Date().toISOString();
  const old = await DB.prepare('SELECT * FROM page_price_checks WHERE product_id=? AND source=? AND listing_key=?').bind(product.id, body.source, key).first();
  const before = old ? {name: product.name, source: body.source, title: '', ...toCheck(old)} : null;
  if (method === 'PUT') {
    const candidate = await DB.prepare('SELECT title, price, seller, run_id FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=?').bind(product.id, body.source, key).first();
    if (!candidate) throw new ApiError(404, '找不到這筆候選，請重新整理');
    if (body.runId !== undefined && body.runId !== candidate.run_id) throw new ApiError(409, '候選已更新，請重新整理');
    const check = validated(body, dayOf(now));
    if (before) before.title = candidate.title;
    await DB.batch([
      DB.prepare(`INSERT INTO page_price_checks (product_id,source,listing_key,available,price,search_price,checked_on,note,checked_at,checked_by,seller,title_snapshot) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(product_id,source,listing_key) DO UPDATE SET available=excluded.available,price=excluded.price,search_price=excluded.search_price,
          checked_on=excluded.checked_on,note=excluded.note,checked_at=excluded.checked_at,checked_by=excluded.checked_by,seller=excluded.seller,title_snapshot=excluded.title_snapshot`)
        .bind(product.id, body.source, key, check.available ? 1 : 0, check.price, candidate.price, check.checkedOn, check.note, now, actor.employeeId, candidate.seller, candidate.title),
      auditStmt(DB, actor, now, 'page_check.set', entity, before, {name: product.name, source: body.source, title: candidate.title, searchPrice: candidate.price, ...check})
    ]);
    return json({ok: true, check: {...check, searchPrice: candidate.price}});
  }
  if (method === 'DELETE') {
    if (!old) throw new ApiError(404, '這筆沒有頁面核對價');
    before.title = (await DB.prepare('SELECT title FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=?').bind(product.id, body.source, key).first())?.title ?? '';
    await DB.batch([
      DB.prepare('DELETE FROM page_price_checks WHERE product_id=? AND source=? AND listing_key=?').bind(product.id, body.source, key),
      auditStmt(DB, actor, now, 'page_check.delete', entity, before, null, true)
    ]);
    return json({ok: true});
  }
  return null;
}
