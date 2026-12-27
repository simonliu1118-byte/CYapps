// 自家賣場（使用者 2026-12-13）：我們自己在各平台的賣場不拿來比價，候選清單也不列入。
// 有 CYPriceDesk 存取權的人都能維護名單（跟判斷一樣，不分角色），每次變更都寫 audit。
// 名稱比對忽略空白與大小寫；飛比給的酷澎商品賣家常只寫「Coupang 酷澎」，那種情況由人把該筆標成自家賣場（listing_judgments.verdict='own'）。
import {ApiError, json, readBody} from './http.js';
import {auditStmt} from './audit.js';
import {normalize} from '../public/catalog-core.js';
import {PLATFORMS} from '../public/compare.js';

export const storeKey = name => normalize(name ?? '').replace(/\s+/g, '').toUpperCase();

const MATCHES = ['exact', 'contains'];
// 名稱包含就算（V1.14.0）：蝦皮賣場名稱前後常加宣傳字，只比完整名稱會漏掉。
const matchesStore = (store, seller) => Boolean(seller) && (store.match === 'contains' ? storeKey(seller).includes(storeKey(store.name)) : storeKey(seller) === storeKey(store.name));

/** Every own store: [{source, name, match}]. */
export const ownStores = async DB => (await DB.prepare('SELECT source, name, match FROM own_stores').all()).results;
export const isOwnStore = (stores, source, seller) => stores.some(s => s.source === source && matchesStore(s, seller));

function input(body) {
  if (!PLATFORMS.includes(body.source)) throw new ApiError(400, '請選擇平台');
  const name = normalize(String(body.name ?? '')).trim();
  if (!name || name.length > 100) throw new ApiError(400, '請填入賣場名稱（100 字內）');
  const match = body.match ?? 'exact';
  if (!MATCHES.includes(match)) throw new ApiError(400, '比對方式不正確');
  if (match === 'contains' && [...storeKey(name)].length < 3) throw new ApiError(400, '「名稱包含就算」至少要 3 個字，避免誤刪別人的賣場');
  return {source: body.source, name, match};
}

// Candidates of the latest checks that come from this store leave the list at once (the next check leaves them out too).
async function dropStatements(DB, store) {
  const rows = (await DB.prepare('SELECT product_id, listing_key, seller FROM latest_candidates WHERE source=?').bind(store.source).all()).results
    .filter(r => matchesStore(store, r.seller));
  return rows.map(r => DB.prepare('DELETE FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=?').bind(r.product_id, store.source, r.listing_key));
}

export async function handleOwnStoresApi(request, env, url, actor) {
  if (url.pathname !== '/api/own-stores') return null;
  const {DB} = env;
  try {
    if (request.method === 'GET') {
      const rows = (await DB.prepare('SELECT source, name, match, created_at FROM own_stores ORDER BY source, name').all()).results;
      return json({stores: rows.map(r => ({source: r.source, name: r.name, match: r.match, createdAt: r.created_at}))});
    }
    if (request.method === 'POST') {
      const store = input(await readBody(request));
      const existing = (await DB.prepare('SELECT name FROM own_stores WHERE source=?').bind(store.source).all()).results;
      if (existing.some(r => storeKey(r.name) === storeKey(store.name))) throw new ApiError(409, '這個賣場已經在名單裡');
      const now = new Date().toISOString();
      const drops = await dropStatements(DB, store);
      await DB.batch([
        DB.prepare('INSERT INTO own_stores (source,name,match,created_at,created_by) VALUES (?,?,?,?,?)').bind(store.source, store.name, store.match, now, actor.employeeId),
        auditStmt(DB, actor, now, 'own_store.create', `${store.source}:${store.name}`, null, {...store, removedCandidates: drops.length}),
        ...drops
      ]);
      return json({store, removedCandidates: drops.length}, 201);
    }
    if (request.method === 'DELETE') {
      const {source, name} = input({source: url.searchParams.get('source'), name: url.searchParams.get('name')}), store = {source, name};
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
