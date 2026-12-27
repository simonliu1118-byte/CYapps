// 垃圾桶 (使用者 2026-12-13): a deleted tracked product stays in the trash for 30 days with all of its data, hidden from every
// page and from scheduling. Workspace admins can list the trash, restore a product (it comes back inactive) or delete it
// permanently at once; the scheduled job deletes expired ones. listing_classifications and search_cache are shared by every
// product, so they are left alone. The product's audit_log rows stay, stamped with the purge time: they are kept for the
// period set on the 資料庫 page (5 years by default, 清單第 11 項) and then removed by src/retention.js.
// 測試商品（清單第 26 項）can all be deleted permanently at once: DELETE /api/trash?test=1.
import {ApiError, json, readBody} from './http.js';
import {auditStmt} from './audit.js';
import {normalize} from '../public/catalog-core.js';

export const TRASH_DAYS = 30;
const DAY_MS = 24 * 3600 * 1000;
const PURGE_PER_TICK = 5;
export const SYSTEM_ACTOR = {employeeId: 'system', displayName: '系統（到期清除）'};
export const isAdmin = principal => ['ADMIN', 'SUPER_ADMIN'].includes(principal?.workspaceRole);
const squash = value => normalize(value).replace(/\s+/g, '').toUpperCase();
const expiryOf = deletedAt => new Date(Date.parse(deletedAt) + TRASH_DAYS * DAY_MS).toISOString();

// Every table that holds a product's own data, children first. The grok_* tables belong to the Grok trial removed in V1.15.0:
// nothing writes them any more, but their old rows still go with the product until a later migration drops the tables.
const OWN_DATA = [
  'DELETE FROM grok_questions WHERE task_id IN (SELECT id FROM grok_tasks WHERE product_id=?)',
  'DELETE FROM grok_task_items WHERE product_id=?',
  'DELETE FROM grok_tasks WHERE product_id=?',
  'DELETE FROM latest_candidates WHERE product_id=?',
  'DELETE FROM price_observations WHERE product_id=?',
  'DELETE FROM group_summaries WHERE product_id=?',
  'DELETE FROM listing_judgments WHERE product_id=?',
  'DELETE FROM listing_matches WHERE product_id=?',
  'DELETE FROM match_job_items WHERE product_id=?',
  'DELETE FROM manual_comparisons WHERE product_id=?',
  'DELETE FROM price_confirmations WHERE product_id=?',
  'DELETE FROM page_price_checks WHERE product_id=?',
  'DELETE FROM tracked_runs WHERE product_id=?'
];

// One batch per product: the guard aborts the whole batch (malformed JSON) if the product is no longer in the trash,
// e.g. restored meanwhile, so nothing is deleted halfway.
function purgeStatements(DB, actor, row, now, reason, expiredBefore = null) {
  return [
    DB.prepare(`SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM tracked_products WHERE id=? AND deleted_at=?
      AND (? IS NULL OR deleted_at<?)) THEN json('not_in_trash') ELSE 1 END`).bind(row.id, row.deleted_at, expiredBefore, expiredBefore),
    // Audit rows kept under a manual comparison's or a Grok task's own id are found before those rows are deleted.
    DB.prepare(`UPDATE audit_log SET product_purged_at=? WHERE product_purged_at IS NULL AND (
      entity_id IN (SELECT id FROM manual_comparisons WHERE product_id=?) OR entity_id IN (SELECT id FROM grok_tasks WHERE product_id=?))`).bind(now, row.id, row.id),
    ...OWN_DATA.map(sql => DB.prepare(sql).bind(row.id)),
    DB.prepare('DELETE FROM tracked_products WHERE id=? AND deleted_at=?').bind(row.id, row.deleted_at),
    auditStmt(DB, actor, now, 'tracked.purge', row.id, {name: row.name, model: row.model, deletedAt: row.deleted_at}, {reason}, true),
    // The product's own rows: tracked.*, candidate.* (its id) and judgment.* / price.* (its id, then ':source:key').
    DB.prepare(`UPDATE audit_log SET product_purged_at=? WHERE product_purged_at IS NULL AND (entity_id=? OR substr(entity_id,1,length(?)+1)=?||':')`).bind(now, row.id, row.id, row.id)
  ];
}

const notInTrash = () => new ApiError(404, '垃圾桶裡沒有這個商品');

async function trashed(DB, id) {
  const row = await DB.prepare('SELECT * FROM tracked_products WHERE id=? AND deleted_at IS NOT NULL').bind(id).first();
  if (!row) throw notInTrash();
  return row;
}

async function list(DB, now) {
  const rows = (await DB.prepare(`SELECT p.id,p.name,p.model,p.package_quantity,p.package_unit,p.deleted_at,p.is_test,
      (SELECT actor_name FROM audit_log WHERE action='tracked.delete' AND entity_id=p.id ORDER BY id DESC LIMIT 1) AS deleted_by
    FROM tracked_products p WHERE p.deleted_at IS NOT NULL ORDER BY p.deleted_at DESC, p.id`).all()).results;
  return rows.map(r => ({
    id: r.id, name: r.name, model: r.model, packageQuantity: r.package_quantity, packageUnit: r.package_unit,
    deletedAt: r.deleted_at, deletedBy: r.deleted_by || '', purgeAt: expiryOf(r.deleted_at), isTest: Boolean(r.is_test),
    daysLeft: Math.max(0, Math.ceil((Date.parse(expiryOf(r.deleted_at)) - now) / DAY_MS))
  }));
}

// A restored product must not silently duplicate one that was added again while it was in the trash.
async function duplicateOf(DB, row) {
  const live = (await DB.prepare('SELECT id,name,model,package_quantity,package_unit,attributes_json FROM tracked_products WHERE deleted_at IS NULL').all()).results;
  return live.find(p => row.model
    ? squash(p.model) === squash(row.model) && p.package_quantity === row.package_quantity && squash(p.package_unit) === squash(row.package_unit) && p.attributes_json === row.attributes_json
    : squash(p.name) === squash(row.name));
}

export async function handleTrashApi(request, env, url, actor) {
  const path = url.pathname;
  if (path !== '/api/trash' && !path.startsWith('/api/trash/')) return null;
  const {DB} = env;
  try {
    if (!isAdmin(actor)) throw new ApiError(403, '只有管理員可以使用垃圾桶');
    if (path === '/api/trash' && request.method === 'GET') return json({days: TRASH_DAYS, products: await list(DB, Date.now())});
    if (path === '/api/trash' && request.method === 'DELETE' && url.searchParams.get('test') === '1') {
      const rows = (await DB.prepare('SELECT id,name,model,deleted_at FROM tracked_products WHERE deleted_at IS NOT NULL AND is_test=1 ORDER BY deleted_at').all()).results;
      const now = new Date().toISOString();
      let purged = 0;
      for (const row of rows) {
        try { await DB.batch(purgeStatements(DB, actor, row, now, 'test')); purged++; }
        catch (error) { if (!String(error.message).includes('malformed JSON')) throw error; }
      }
      return json({purged});
    }
    const match = path.match(/^\/api\/trash\/([^/]+)(?:\/(restore))?$/);
    if (!match) return null;
    const id = decodeURIComponent(match[1]);
    const now = new Date().toISOString();

    if (match[2] === 'restore' && request.method === 'POST') {
      const body = await readBody(request);
      const row = await trashed(DB, id);
      // One CY Web 品號 ↔ one tracked product: cannot come back while another product uses its 品號.
      const sameItemNo = row.cyweb_item_no && await DB.prepare('SELECT name FROM tracked_products WHERE cyweb_item_no=? AND deleted_at IS NULL').bind(row.cyweb_item_no).first();
      if (sameItemNo) return json({error: `CY Web 品號 ${row.cyweb_item_no} 已由「${sameItemNo.name}」追蹤，請先改掉那一件的品號再救回。`, code: 'CYWEB_ITEM_TAKEN'}, 409);
      const duplicate = await duplicateOf(DB, row);
      if (duplicate && body.confirmDuplicate !== true) {
        return json({error: `追蹤清單已有相同的商品「${duplicate.name}」，救回後會有兩件一樣的。`, code: 'DUPLICATE', duplicate: {id: duplicate.id, name: duplicate.name}}, 409);
      }
      // Comes back inactive: checking starts only after someone turns it on again.
      const [restored] = await DB.batch([
        DB.prepare('UPDATE tracked_products SET deleted_at=NULL,active=0,revision=revision+1,updated_at=?,updated_by=? WHERE id=? AND deleted_at=?')
          .bind(now, actor.employeeId, id, row.deleted_at),
        auditStmt(DB, actor, now, 'tracked.restore', id, {name: row.name, model: row.model, deletedAt: row.deleted_at}, {name: row.name, model: row.model, active: false}, true)
      ]);
      if (!restored.meta.changes) throw notInTrash();
      return json({ok: true, id});
    }

    if (!match[2] && request.method === 'DELETE') {
      const row = await trashed(DB, id);
      try { await DB.batch(purgeStatements(DB, actor, row, now, 'manual')); }
      catch (error) { if (String(error.message).includes('malformed JSON')) throw notInTrash(); throw error; }
      return json({ok: true});
    }
  } catch (error) {
    if (error instanceof ApiError) return json({error: error.message}, error.status);
    throw error;
  }
  return null;
}

// Cron: permanently deletes products that have been in the trash for more than 30 days, a few per tick.
export async function purgeExpired(env, {now = Date.now()} = {}) {
  const before = new Date(now - TRASH_DAYS * DAY_MS).toISOString();
  const rows = (await env.DB.prepare('SELECT id,name,model,deleted_at FROM tracked_products WHERE deleted_at IS NOT NULL AND deleted_at<? ORDER BY deleted_at LIMIT ?')
    .bind(before, PURGE_PER_TICK).all()).results;
  const purged = [];
  for (const row of rows) {
    try { await env.DB.batch(purgeStatements(env.DB, SYSTEM_ACTOR, row, new Date(now).toISOString(), 'expired', before)); purged.push(row.id); }
    catch (error) { if (!String(error.message).includes('malformed JSON')) throw error; }
  }
  return purged;
}
