// GET /api/pending（?view=count｜groups｜matched）: every tracked product's 待確認 candidates (latest_candidates.grp = 'pending'), grouped by product.
// 測試商品不列入（清單第 26 項）；它的待確認仍可在商品詳情裡審。
import {json} from './http.js';
import {toCandidate} from './tracking.js';

// 看圖後直接計入、還沒有人核對過的賣場（V1.19.0）：第一批要並排給人看過才放手。人按過（對或不對）就有人工判斷，不再列出。
// 只算這一輪真的用看圖結果分組的（photo_match＝那時的商品照，標題和圖片也沒變）；看圖關閉時是空的。
const MATCHED_SHOWN = 60;
const FROM_MATCHED = `FROM listing_matches m
  JOIN latest_candidates c ON c.product_id=m.product_id AND c.source=m.source AND c.listing_key=m.listing_key
  JOIN tracked_products p ON p.id=m.product_id
  WHERE m.verdict='same' AND m.confident=1 AND c.grp IN ('same','other') AND p.deleted_at IS NULL AND p.photo_match=m.photo_id
    AND c.title=m.title_snapshot AND c.image=m.image_snapshot
    AND NOT EXISTS(SELECT 1 FROM listing_judgments j WHERE j.product_id=m.product_id AND j.source=m.source AND j.listing_key=m.listing_key)`;
const matchedCount = async DB => (await DB.prepare('SELECT COUNT(*) AS n ' + FROM_MATCHED).first()).n;

export async function handlePendingApi(request, env, url) {
  if (url.pathname !== '/api/pending' || request.method !== 'GET') return null;
  const fromPending = "FROM latest_candidates c JOIN tracked_products p ON p.id=c.product_id WHERE c.grp='pending' AND p.deleted_at IS NULL AND p.is_test=0";
  if (url.searchParams.get('view')==='count') {
    return json(await env.DB.prepare('SELECT COUNT(*) AS count '+fromPending).first());
  }
  if (url.searchParams.get('view')==='groups') {
    const products=(await env.DB.prepare(`SELECT p.id,p.name,p.model,COUNT(*) AS count,
      SUM(c.source='shopee') AS shopee,SUM(c.source='momo') AS momo,SUM(c.source='coupang') AS coupang,
      MIN((SELECT started_at FROM tracked_runs WHERE id=c.run_id)) AS oldest
      ${fromPending} GROUP BY p.id ORDER BY oldest,p.name,p.id`).all()).results;
    return json({products,count:products.reduce((sum,p)=>sum+p.count,0),matched:await matchedCount(env.DB)});
  }
  if (url.searchParams.get('view')==='matched') {
    const rows=(await env.DB.prepare(`SELECT c.*,m.reason AS match_reason,p.name,p.package_quantity,p.package_unit,p.cyweb_photo_id
      ${FROM_MATCHED} ORDER BY m.judged_at DESC,m.product_id,m.source,m.listing_key LIMIT ?`).bind(MATCHED_SHOWN).all()).results;
    return json({count:await matchedCount(env.DB),listings:rows.map(r=>({...toCandidate(r),matchReason:r.match_reason,
      product:{id:r.product_id,name:r.name,packageQuantity:r.package_quantity,packageUnit:r.package_unit,photoId:r.cyweb_photo_id}}))});
  }
  const rows = (await env.DB.prepare(
    `SELECT c.*, p.name, p.model, p.package_quantity, p.package_unit FROM latest_candidates c JOIN tracked_products p ON p.id=c.product_id WHERE c.grp='pending' AND p.deleted_at IS NULL AND p.is_test=0 ORDER BY p.name, p.id, c.source, c.price, c.listing_key`
  ).all()).results;
  const products = [];
  for (const row of rows) {
    let product = products.at(-1);
    if (product?.id !== row.product_id) {
      product = {id: row.product_id, name: row.name, model: row.model, packageQuantity: row.package_quantity, packageUnit: row.package_unit, candidates: []};
      products.push(product);
    }
    product.candidates.push(toCandidate(row));
  }
  return json({count: rows.length, products});
}
