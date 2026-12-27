// 賣場換了識別碼（飛比連結變了、圖片換了）時，把人做過的判斷、頁面核對價、價格確認接到新的識別碼（V1.14.0）。
// 只認「同平台、同標題、同賣家」而且一對一的；分不出來就不套用，改請人再確認。momo 有商品編號，不需要接。
import {sellerKey} from '../public/catalog-core.js';
import {auditStmt} from './audit.js';

const CARRY_ACTOR = {employeeId: 'system', displayName: '系統（查價）'};
const TABLES = {judgments: 'listing_judgments', checks: 'page_price_checks', prices: 'price_confirmations'};

const outcome = r => JSON.stringify([r.verdict ?? null, r.package_quantity ?? null, r.package_unit ?? '', r.box_count ?? null, r.content_quantity ?? null]);

// source: shopee / coupang; current: this check's listings [{key, title, seller}]; stored: rows of one table for this product and
// source, each with listing_key, title_snapshot, seller (null = unknown), at (when it was decided).
// Returns moves [{row, to, seller}] and the Set of current keys that a person has to look at again.
export function planCarry(source, current, stored) {
  const live = new Set(current.map(c => c.key)), taken = new Set(stored.map(r => r.listing_key));
  const free = current.filter(c => !taken.has(c.key));
  const waiting = stored.filter(r => !live.has(r.listing_key) && r.title_snapshot);
  const moves = [], recheck = new Set(), groups = new Map();
  for (const row of waiting) {
    const known = source !== 'shopee' || (row.seller !== null && row.seller !== undefined);
    const peers = free.filter(c => c.title === row.title_snapshot && (!known || sellerKey(source, c.seller) === sellerKey(source, row.seller)));
    if (!peers.length) continue;
    if (!known || peers.length > 1) { for (const p of peers) recheck.add(p.key); continue; }
    groups.set(peers[0].key, [...(groups.get(peers[0].key) || []), {row, peer: peers[0]}]);
  }
  for (const [key, list] of groups) {
    if (recheck.has(key)) continue;
    // Two old records for one listing (its link changed before): agreeing ones count as one, the newest; otherwise ask.
    if (new Set(list.map(x => outcome(x.row))).size > 1) { recheck.add(key); continue; }
    const {row, peer} = list.reduce((a, b) => String(b.row.at) > String(a.row.at) ? b : a);
    moves.push({row, to: peer.key, seller: peer.seller});
  }
  return {moves, recheck};
}

const read = async (DB, productId) => ({
  judgments: (await DB.prepare('SELECT *, decided_at AS at FROM listing_judgments WHERE product_id=?').bind(productId).all()).results,
  checks: (await DB.prepare('SELECT source, listing_key, seller, title_snapshot, checked_at AS at FROM page_price_checks WHERE product_id=?').bind(productId).all()).results,
  prices: (await DB.prepare('SELECT source, listing_key, seller, title_snapshot, confirmed_at AS at FROM price_confirmations WHERE product_id=?').bind(productId).all()).results
});

/** Judgments by "source\u001fkey" with the carried ones under their new key, the listings to ask about again, and the writes. */
export async function carryRecords(DB, product, listings, now) {
  const stored = await read(DB, product.id);
  const judgments = new Map(stored.judgments.map(j => [`${j.source}\u001f${j.listing_key}`, j]));
  const recheck = new Set(), statements = [], items = [], counts = {judgments: 0, checks: 0, prices: 0};
  for (const source of ['shopee', 'coupang']) {
    const current = listings.filter(l => l.source === source);
    if (!current.length) continue;
    for (const [kind, table] of Object.entries(TABLES)) {
      const plan = planCarry(source, current, stored[kind].filter(r => r.source === source));
      if (kind === 'judgments') for (const key of plan.recheck) recheck.add(`${source}\u001f${key}`);
      for (const {row, to, seller} of plan.moves) {
        statements.push(DB.prepare(`UPDATE OR IGNORE ${table} SET listing_key=?, seller=? WHERE product_id=? AND source=? AND listing_key=?`)
          .bind(to, seller, product.id, source, row.listing_key));
        counts[kind]++;
        if (kind !== 'judgments') continue;
        judgments.delete(`${source}\u001f${row.listing_key}`);
        judgments.set(`${source}\u001f${to}`, row);
        items.push({source, title: row.title_snapshot, verdict: row.verdict});
      }
    }
  }
  if (statements.length) statements.push(auditStmt(DB, CARRY_ACTOR, now, 'judgment.carry', product.id, null, {name: product.name, ...counts, items}));
  return {judgments, recheck, statements};
}
