// 自家賣場（使用者 2026-12-13）：我們自己在各平台的賣場不拿來比價，候選清單也不列入。
// 有 CYPriceDesk 存取權的人都能維護名單（跟判斷一樣，不分角色），每次變更都寫 audit。
// 名稱比對忽略空白與大小寫；飛比給的酷澎商品賣家常只寫「Coupang 酷澎」，那種情況由人把該筆標成自家賣場（listing_judgments.verdict='own'）。
import {ApiError, json, readBody} from './http.js';
import {auditStmt} from './audit.js';
import {normalize} from '../public/catalog-core.js';
import {PLATFORMS} from '../public/compare.js';

export const storeKey = name => normalize(name ?? '').replace(/\s+/g, '').toUpperCase();

/** Map source → Set of normalised own-store names. */
export async function ownStores(DB) {
  const stores = new Map(PLATFORMS.map(p => [p, new Set()]));
  for (const r of (await DB.prepare('SELECT source, name FROM own_stores').all()).results) stores.get(r.source)?.add(storeKey(r.name));
  return stores;
}
export const isOwnStore = (stores, source, seller) => Boolean(seller) && Boolean(stores.get(source)?.has(storeKey(seller)));

function input(body) {
  if (!PLATFORMS.includes(body.source)) throw new ApiError(400, '請選擇平台');
  const name = normalize(String(body.name ?? '')).trim();
  if (!name || name.length > 100) throw new ApiError(400, '請填入賣場名稱（100 字內）');
  return {source: body.source, name};
}

// Candidates of the latest checks that come from this store leave the list at once (the next check leaves them out too).
async function dropStatements(DB, source, name) {
  const key = storeKey(name);
  const rows = (await DB.prepare('SELECT product_id, listing_key, seller FROM latest_candidates WHERE source=?').bind(source).all()).results
    .filter(r => storeKey(r.seller) === key);
  return rows.map(r => DB.prepare('DELETE FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=?').bind(r.product_id, source, r.listing_key));
}

export async function handleOwnStoresApi(request, env, url, actor) {
  if (url.pathname !== '/api/own-stores') return null;
  const {DB} = env;
  try {
    if (request.method === 'GET') {
      const rows = (await DB.prepare('SELECT source, name, created_at FROM own_stores ORDER BY source, name').all()).results;
      return json({stores: rows.map(r => ({source: r.source, name: r.name, createdAt: r.created_at}))});
    }
    if (request.method === 'POST') {
      const store = input(await readBody(request));
      const existing = (await DB.prepare('SELECT name FROM own_stores WHERE source=?').bind(store.source).all()).results;
      if (existing.some(r => storeKey(r.name) === storeKey(store.name))) throw new ApiError(409, '這個賣場已經在名單裡');
      const now = new Date().toISOString();
      const drops = await dropStatements(DB, store.source, store.name);
      await DB.batch([
        DB.prepare('INSERT INTO own_stores (source,name,created_at,created_by) VALUES (?,?,?,?)').bind(store.source, store.name, now, actor.employeeId),
        auditStmt(DB, actor, now, 'own_store.create', `${store.source}:${store.name}`, null, {...store, removedCandidates: drops.length}),
        ...drops
      ]);
      return json({store, removedCandidates: drops.length}, 201);
    }
    if (request.method === 'DELETE') {
      const store = input({source: url.searchParams.get('source'), name: url.searchParams.get('name')});
      const now = new Date().toISOString();
      const [removed] = await DB.batch([
        DB.prepare('DELETE FROM own_stores WHERE source=? AND name=?').bind(store.source, store.name),
        auditStmt(DB, actor, now, 'own_store.delete', `${store.source}:${store.name}`, store, null, true)
      ]);
      if (!removed.meta.changes) throw new ApiError(404, '找不到這個賣場');
      return json({ok: true});
    }
  } catch (error) {
    if (error instanceof ApiError) return json({error: error.message}, error.status);
    throw error;
  }
  return null;
}
