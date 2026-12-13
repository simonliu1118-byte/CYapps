// GET /api/pending: every tracked product's 待確認 candidates (latest_candidates.grp = 'pending'), grouped by product.
// 測試商品不列入（清單第 26 項）；它的待確認仍可在商品詳情裡審。
import {candidateJoin,candidateCols} from './grok-store.js';
import {json} from './http.js';
import {toCandidate} from './tracking.js';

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
    return json({products,count:products.reduce((sum,p)=>sum+p.count,0)});
  }
  const rows = (await env.DB.prepare(
    `SELECT c.*, ${candidateCols}, p.name, p.model, p.package_quantity, p.package_unit,
      EXISTS(SELECT 1 FROM latest_candidates eligible WHERE eligible.product_id=p.id
        AND eligible.source IN ('momo','coupang') AND eligible.grp IN ('pending','other')) AS can_judge FROM latest_candidates c ${candidateJoin} JOIN tracked_products p ON p.id=c.product_id WHERE c.grp='pending' AND p.deleted_at IS NULL AND p.is_test=0 ORDER BY p.name, p.id, c.source, c.price, c.listing_key`
  ).all()).results;
  const products = [];
  for (const row of rows) {
    let product = products.at(-1);
    if (product?.id !== row.product_id) {
      product = {id: row.product_id, name: row.name, model: row.model, packageQuantity: row.package_quantity, packageUnit: row.package_unit, canJudge:Boolean(row.can_judge), candidates: []};
      products.push(product);
    }
    product.candidates.push(toCandidate(row));
  }
  return json({count: rows.length, products});
}
