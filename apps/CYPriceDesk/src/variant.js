// 可能是規格價（待改清單第 19 項）: which low same-spec prices a person has confirmed as real. The rule that flags them is
// public/compare.js (variantPrices), shared with the browser; this module only stores and reads the confirmations.
// PUT /api/tracked/:id/variant-prices {source, listingKey, runId}  → 確認這個價格是真的（記下目前的價格）
// DELETE /api/tracked/:id/variant-prices?source=&listingKey=        → 取消確認
import {ApiError, json, readBody} from './http.js';
import {auditStmt} from './audit.js';
import {PLATFORMS, listingId} from '../public/compare.js';

// Map productId → Map listingId → confirmed price; one product when `productId` is given.
export async function confirmedPrices(DB, productId = null) {
  const rows = (await (productId
    ? DB.prepare('SELECT product_id, source, listing_key, price FROM price_confirmations WHERE product_id=?').bind(productId)
    : DB.prepare('SELECT product_id, source, listing_key, price FROM price_confirmations')).all()).results;
  const by = new Map();
  for (const r of rows) {
    if (!by.has(r.product_id)) by.set(r.product_id, new Map());
    by.get(r.product_id).set(listingId(r.source, r.listing_key), r.price);
  }
  return by;
}

export async function handleVariantPrices(request, url, DB, actor, product) {
  const method = request.method;
  const body = method === 'PUT' ? await readBody(request) : {source: url.searchParams.get('source'), listingKey: url.searchParams.get('listingKey')};
  if (!PLATFORMS.includes(body.source)) throw new ApiError(400, '不支援的查詢來源');
  const key = String(body.listingKey ?? '');
  const entity = `${product.id}:${body.source}:${key}`;
  const now = new Date().toISOString();
  if (method === 'PUT') {
    const candidate = await DB.prepare("SELECT title, price, seller, run_id FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=? AND grp='same'").bind(product.id, body.source, key).first();
    if (!candidate || candidate.price === null) throw new ApiError(404, '找不到這筆同規格候選，請重新整理');
    if (body.runId !== undefined && body.runId !== candidate.run_id) throw new ApiError(409, '候選已更新，請重新整理');
    await DB.batch([
      DB.prepare(`INSERT INTO price_confirmations (product_id,source,listing_key,price,confirmed_at,confirmed_by,seller,title_snapshot) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(product_id,source,listing_key) DO UPDATE SET price=excluded.price,confirmed_at=excluded.confirmed_at,confirmed_by=excluded.confirmed_by,seller=excluded.seller,title_snapshot=excluded.title_snapshot`)
        .bind(product.id, body.source, key, candidate.price, now, actor.employeeId, candidate.seller, candidate.title),
      auditStmt(DB, actor, now, 'price.confirm', entity, null, {name: product.name, source: body.source, title: candidate.title, price: candidate.price})
    ]);
    return json({ok: true, price: candidate.price});
  }
  if (method === 'DELETE') {
    const old = await DB.prepare('SELECT price FROM price_confirmations WHERE product_id=? AND source=? AND listing_key=?').bind(product.id, body.source, key).first();
    if (!old) throw new ApiError(404, '這筆價格沒有確認過');
    const title = (await DB.prepare('SELECT title FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=?').bind(product.id, body.source, key).first())?.title ?? '';
    await DB.batch([
      DB.prepare('DELETE FROM price_confirmations WHERE product_id=? AND source=? AND listing_key=?').bind(product.id, body.source, key),
      auditStmt(DB, actor, now, 'price.unconfirm', entity, {name: product.name, source: body.source, title, price: old.price}, null, true)
    ]);
    return json({ok: true});
  }
  return null;
}
