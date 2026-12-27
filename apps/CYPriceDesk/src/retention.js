// 資料保留與資料庫管理（待改清單第 11 項，Simon 2026-12-13）:
// - 操作紀錄：商品還在（含垃圾桶）或不屬於任何商品的，永久保留；商品永久刪除後，它的紀錄從刪除那天起保留 5 年，
//   到期由排程刪掉。年數是設定值。
// - 歷史價格：超過 365 天（設定值）的，每件商品每個平台每天只留一筆摘要（最低價、中位數、筆數）。
// - 管理頁：資料庫大小、各表筆數，超過 1 GB 提醒；兩個期限可改；飛比轉址網址改用商品編號的整理（先算筆數再執行）。
// The cleanup runs on the ten-minute round between 03:00 and 05:00 Taipei, a bounded chunk per tick, each chunk audited in its batch.
import {ApiError, json, readBody} from './http.js';
import {auditStmt} from './audit.js';
import {isAdmin} from './trash.js';
import {calcStats, listingKeyOf} from '../public/catalog-core.js';
import {dayOf, listingId, variantPrices} from '../public/compare.js';

export const WARN_BYTES = 1e9;
const HOUR_MS = 3600 * 1000, DAY_MS = 24 * HOUR_MS, TAIPEI_MS = 8 * HOUR_MS;
const SYSTEM = {employeeId: 'system', displayName: '系統（每日整理）'};
const AUDIT_CHUNK = 500, PRODUCTS_PER_TICK = 10, STATEMENT_BUDGET = 400, REKEY_CHUNK = 100;
export const SETTINGS = {
  auditYearsAfterPurge: {label: '商品永久刪除後，操作紀錄保留幾年', default: 5, min: 1, max: 50},
  priceDetailDays: {label: '歷史價格逐筆保留幾天（更舊的每天只留一筆摘要）', default: 365, min: 90, max: 3650}
};
const REKEY_TABLES = ['listing_judgments', 'listing_classifications', 'listing_matches', 'match_job_items', 'latest_candidates', 'price_observations', 'price_confirmations', 'page_price_checks'];

export async function readSettings(DB) {
  const rows = (await DB.prepare('SELECT key, value FROM app_settings').all()).results;
  const stored = Object.fromEntries(rows.map(r => [r.key, r.value]));
  return Object.fromEntries(Object.entries(SETTINGS).map(([key, s]) => {
    const n = Number(stored[key]);
    return [key, Number.isInteger(n) && n >= s.min && n <= s.max ? n : s.default];
  }));
}

const yearsBefore = (now, years) => { const d = new Date(now); d.setUTCFullYear(d.getUTCFullYear() - years); return d.toISOString(); };
export const inCleanupWindow = now => { const h = new Date(now + TAIPEI_MS).getUTCHours(); return h >= 3 && h < 5; };

// One product's observations older than the cutoff become one row per platform per Taipei day: the last check of that day,
// with option prices (清單第 19 項) left out as the chart leaves them out. Returns the statements, or [] when nothing is old.
async function summaryStatements(DB, productId, cutoff) {
  const rows = (await DB.prepare('SELECT * FROM price_observations WHERE product_id=? AND median_price IS NULL AND observed_at<? ORDER BY observed_at, id').bind(productId, cutoff).all()).results;
  if (!rows.length) return {statements: [], removed: 0, added: 0};
  const confirmed = new Map((await DB.prepare('SELECT source, listing_key, price FROM price_confirmations WHERE product_id=?').bind(productId).all()).results
    .map(r => [listingId(r.source, r.listing_key), r.price]));
  const byRun = new Map();
  for (const r of rows) byRun.set(r.run_id, [...(byRun.get(r.run_id) || []), r]);
  const last = new Map();   // source|day → rows of the last run that day
  for (const list of byRun.values()) {
    const variants = variantPrices(list.map(r => ({source: r.source, key: r.listing_key, price: r.price})), confirmed);
    const kept = list.filter(r => !variants.has(listingId(r.source, r.listing_key)));
    for (const source of new Set(kept.map(r => r.source))) {
      const mine = kept.filter(r => r.source === source), slot = `${source}|${dayOf(mine[0].observed_at)}`;
      const prev = last.get(slot);
      if (!prev || prev[0].observed_at <= mine[0].observed_at) last.set(slot, mine);
    }
  }
  const statements = [...last.values()].map(list => {
    const stats = calcStats(list.map(r => r.price)), low = list.find(r => r.price === stats.min);
    return DB.prepare('INSERT INTO price_observations (run_id,product_id,source,listing_key,seller,title,price,url,observed_at,median_price,sample_count) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind(low.run_id, productId, low.source, low.listing_key, low.seller, low.title, stats.min, low.url, low.observed_at, stats.median, stats.count);
  });
  statements.push(DB.prepare('DELETE FROM price_observations WHERE product_id=? AND median_price IS NULL AND observed_at<?').bind(productId, cutoff));
  return {statements, removed: rows.length, added: last.size};
}

// Cron: one bounded chunk of the daily cleanup. Writes nothing (and no audit row) when nothing is due.
export async function runRetention(env, {now = Date.now()} = {}) {
  if (!inCleanupWindow(now)) return null;
  const {DB} = env;
  const settings = await readSettings(DB);
  const auditCutoff = yearsBefore(now, settings.auditYearsAfterPurge);
  const priceCutoff = new Date(now - settings.priceDetailDays * DAY_MS).toISOString();
  const auditDue = (await DB.prepare('SELECT COUNT(*) AS n FROM (SELECT id FROM audit_log WHERE product_purged_at IS NOT NULL AND product_purged_at<? LIMIT ?)').bind(auditCutoff, AUDIT_CHUNK).first()).n;
  const products = (await DB.prepare('SELECT DISTINCT product_id FROM price_observations WHERE median_price IS NULL AND observed_at<? LIMIT ?').bind(priceCutoff, PRODUCTS_PER_TICK).all()).results;
  const statements = [];
  let pricesSummarized = 0, summaryRows = 0;
  for (const {product_id} of products) {
    const part = await summaryStatements(DB, product_id, priceCutoff);
    if (statements.length && statements.length + part.statements.length > STATEMENT_BUDGET) break;
    statements.push(...part.statements);
    pricesSummarized += part.removed;
    summaryRows += part.added;
  }
  if (!auditDue && !statements.length) return {auditDeleted: 0, pricesSummarized: 0, summaryRows: 0};
  const at = new Date(now).toISOString();
  await DB.batch([
    DB.prepare('DELETE FROM audit_log WHERE id IN (SELECT id FROM audit_log WHERE product_purged_at IS NOT NULL AND product_purged_at<? ORDER BY id LIMIT ?)').bind(auditCutoff, AUDIT_CHUNK),
    ...statements,
    auditStmt(DB, SYSTEM, at, 'retention.run', null, null, {auditDeleted: auditDue, pricesSummarized, summaryRows, settings})
  ]);
  return {auditDeleted: auditDue, pricesSummarized, summaryRows};
}

// D1 reports the database size with every query (meta.size_after); local SQLite falls back to the page count.
async function databaseSize(DB) {
  try {
    const result = await DB.prepare('SELECT 1').run();
    if (Number.isFinite(result?.meta?.size_after)) return result.meta.size_after;
  } catch { /* fall through */ }
  try {
    const pages = await DB.prepare('PRAGMA page_count').first(), size = await DB.prepare('PRAGMA page_size').first();
    const bytes = Object.values(pages || {})[0] * Object.values(size || {})[0];
    return Number.isFinite(bytes) ? bytes : null;
  } catch { return null; }
}

// Feebee links that now get a product number as their key (listingKeyOf), per table.
async function rekeyPlan(DB) {
  const plan = [];
  for (const table of REKEY_TABLES) {
    const rows = (await DB.prepare(`SELECT source, listing_key, COUNT(*) AS n FROM ${table} WHERE source IN ('shopee','coupang') AND listing_key LIKE 'http%' GROUP BY source, listing_key`).all()).results;
    for (const r of rows) {
      const key = listingKeyOf(r.source, r.listing_key);
      if (key !== r.listing_key) plan.push({table, source: r.source, from: r.listing_key, to: key, rows: r.n});
    }
  }
  return plan;
}

export async function handleAdminApi(request, env, url, actor) {
  const path = url.pathname;
  if (!path.startsWith('/api/admin/')) return null;
  const {DB} = env;
  try {
    if (!isAdmin(actor)) throw new ApiError(403, '只有管理員可以使用資料庫管理');
    if (path === '/api/admin/database' && request.method === 'GET') {
      // Every table the database has, so a table a later migration adds or drops needs no change here.
      const names = (await DB.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name<>'d1_migrations' ORDER BY name").all()).results.map(r => r.name);
      const tables = [];
      for (const name of names) tables.push({name, rows: (await DB.prepare(`SELECT COUNT(*) AS n FROM ${name}`).first()).n});
      const plan = await rekeyPlan(DB);
      return json({sizeBytes: await databaseSize(DB), warnBytes: WARN_BYTES, tables, settings: await readSettings(DB),
        settingRules: SETTINGS, rekey: {links: plan.length, rows: plan.reduce((sum, p) => sum + p.rows, 0)}});
    }
    if (path === '/api/admin/settings' && request.method === 'PUT') {
      const body = await readBody(request);
      const before = await readSettings(DB), after = {};
      for (const [key, rule] of Object.entries(SETTINGS)) {
        if (body[key] === undefined) continue;
        const n = Number(body[key]);
        if (!Number.isInteger(n) || n < rule.min || n > rule.max) throw new ApiError(400, `${rule.label}：請填 ${rule.min} 到 ${rule.max} 的整數`);
        if (n !== before[key]) after[key] = n;
      }
      if (!Object.keys(after).length) return json({settings: before});
      const now = new Date().toISOString();
      await DB.batch([
        ...Object.entries(after).map(([key, value]) => DB.prepare(`INSERT INTO app_settings (key,value,updated_at,updated_by) VALUES (?,?,?,?)
          ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at,updated_by=excluded.updated_by`).bind(key, String(value), now, actor.employeeId)),
        auditStmt(DB, actor, now, 'settings.update', null, Object.fromEntries(Object.keys(after).map(k => [k, before[k]])), after)
      ]);
      return json({settings: await readSettings(DB)});
    }
    // §11.3: the page shows the count first; the person confirms with the count they saw.
    if (path === '/api/admin/rekey' && request.method === 'POST') {
      const body = await readBody(request);
      const plan = await rekeyPlan(DB);
      if (Number(body.expectedLinks) !== plan.length) throw new ApiError(409, '要整理的筆數已經變了，請重新整理頁面再確認');
      const now = new Date().toISOString();
      for (let i = 0; i < plan.length; i += REKEY_CHUNK) {
        const chunk = plan.slice(i, i + REKEY_CHUNK);
        await DB.batch([
          ...chunk.map(p => DB.prepare(`UPDATE OR IGNORE ${p.table} SET listing_key=? WHERE source=? AND listing_key=?`).bind(p.to, p.source, p.from)),
          auditStmt(DB, actor, now, 'listing.rekey', null, null, {changed: chunk.reduce((sum, p) => sum + p.rows, 0), links: chunk.length})
        ]);
      }
      return json({links: plan.length, rows: plan.reduce((sum, p) => sum + p.rows, 0)});
    }
  } catch (error) {
    if (error instanceof ApiError) return json({error: error.message}, error.status);
    throw error;
  }
  return null;
}
