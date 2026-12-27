import {ApiError} from './http.js';
// One price check of a tracked product, and the scheduled entry point (WO-1.3.0 §2.6, §2.7; keywords per WO-1.4.0 §2.3).
import {GAP_MS, querySource} from './search.js';
import {flagsOf, judgmentOf, parsedOf} from './grouping.js';
import {groupCandidate, photoMatches} from './photo-match.js';
import {isOwnStore, ownStores} from './own-stores.js';
import {effectiveKeywords, wideKeywords} from './keywords.js';
import {carryRecords} from './listing-carry.js';
import {sellerKey, toListings, uniqueListings} from '../public/catalog-core.js';
import {dayOf} from '../public/compare.js';
import {auditStmt} from './audit.js';
import {fetcherConfigured} from './fetcher-client.js';
import {cacheFrom, cacheStatement, readCywebItem} from './cyweb.js';

const HOUR_MS = 3600 * 1000;
const DAY_MS = 24 * HOUR_MS;
const TAIPEI_MS = 8 * HOUR_MS;
const USABLE = ['ok', 'no_match', 'no_price'];
const PLATFORM_SOURCES = ['shopee', 'momo', 'coupang'];
// shopee and coupang come from the same Feebee page.
const UPSTREAMS = {momo: ['momo'], feebee: ['shopee', 'coupang']};
// 查得到頁面但沒有任何結果時，連續幾次（不同天）才把舊清單清掉。
const MISSES = 3;
// Which platforms a check looks at: with a CY Web 品號, only those with a 網路價 (blank and 0 both mean 不比價, and arrive
// here as null); without a 品號 there is no own price to compare, and the check keeps showing the market on all three.
export const comparedPlatforms = ownPrices => Object.fromEntries(PLATFORM_SOURCES.map(p => [p, !ownPrices || ownPrices[p] !== null && ownPrices[p] !== undefined]));

export const toTracked = row => ({
  id: row.id, name: row.name, model: row.model, attributes: JSON.parse(row.attributes_json),
  packageQuantity: row.package_quantity, packageUnit: row.package_unit, cywebItemNo: row.cyweb_item_no,
  keyword: row.keyword, momoKeyword: row.momo_keyword, feebeeKeyword: row.feebee_keyword,
  myPrices: {shopee: row.my_price_shopee, momo: row.my_price_momo, coupang: row.my_price_coupang},
  myUrls: {shopee: row.my_url_shopee, momo: row.my_url_momo, coupang: row.my_url_coupang},
  // Per platform: how many checks in a row found nothing, when it last found something, and the wider words if they were used.
  search: Object.fromEntries(Object.entries(JSON.parse(row.source_state_json || '{}')).filter(([k]) => PLATFORM_SOURCES.includes(k))),
  active: Boolean(row.active), nextRunAt: row.next_run_at, lastRunAt: row.last_run_at, revision: row.revision, isTest: Boolean(row.is_test),
  // photoId = CY Web 封面照的編號，'' = 還沒有商品照。
  // 我的售價 comes from CY Web; status '' (no 品號), ok, inactive (停用 in CY Web), not_found. live=false: CY Web unreachable just now.
  cyweb: {status: row.cyweb_status ?? '', syncedAt: row.cyweb_synced_at ?? null, live: row.cyweb_live ?? null, photoId: row.cyweb_photo_id}
});

// A random moment 08:00-22:00 Taipei time, a whole number of days (minDays..maxDays) after `now`, never before `now`.
export function randomRunTime(now, minDays, maxDays, rand = Math.random) {
  const days = minDays + Math.floor(rand() * (maxDays - minDays + 1));
  const day = new Date(now + TAIPEI_MS + days * DAY_MS);
  const minutes = 8 * 60 + Math.floor(rand() * 14 * 60);
  return Math.max(now, Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), 0, minutes) - TAIPEI_MS);
}

export const inRunWindow = now => {
  const hour = new Date(now + TAIPEI_MS).getUTCHours();
  return hour >= 8 && hour < 22;
};

const waitGap = () => new Promise(resolve => setTimeout(resolve, GAP_MS + 200));
const usable = result => USABLE.includes(result.status);

// One upstream with one set of words: {platform: result} for the platforms compared there.
async function ask(env, upstream, platforms, words) {
  const found = {};
  // One Feebee fetch serves both platforms; the second query reads the same cached page.
  for (const p of platforms) found[p] = await querySource(env, p, words, 1);
  return found;
}
const listingsIn = found => Object.fromEntries(Object.entries(found).map(([p, r]) => [p, usable(r) ? toListings(p, r.results) : []]));
const allEmpty = found => Object.values(found).every(usable) && Object.values(listingsIn(found)).every(list => !list.length);
const worst = found => Object.values(found).find(r => !usable(r))?.status ?? Object.values(found).find(r => r.status === 'ok')?.status ?? Object.values(found)[0].status;

// Asks every upstream with the full name, then — only where that finds nothing at all — once more with wider words.
// momo answers a full name without any hit with a page the reader cannot recognise (format_changed), so that also asks wider.
// Per upstream: {status, full, wide, words}; full / wide are {platform: listings}, wide is null when it was not needed.
async function search(env, product, needed) {
  const words = effectiveKeywords(product), wider = wideKeywords(product), out = {};
  for (const [u, platforms] of Object.entries(needed)) {
    const found = await ask(env, u, platforms, words[u]);
    out[u] = {status: worst(found), full: listingsIn(found), wide: null, words: words[u], fromCache: Object.values(found)[0].fromCache,
      shape: Object.values(found)[0].shape ?? null, again: Boolean(wider[u]) && (allEmpty(found) || u === 'momo' && worst(found) === 'format_changed')};
  }
  const again = Object.keys(out).filter(u => out[u].again);
  if (!again.length) return out;
  await (env.sleep ?? waitGap)();
  for (const u of again) {
    const first = out[u], found = await ask(env, u, needed[u], wider[u]), status = worst(found);
    if (usable({status})) Object.assign(first, {status, wide: listingsIn(found), words: wider[u]});
    // The wider words failed in a way worth retrying: treat the whole upstream as not checked. An unreadable momo page after
    // an empty answer only means nothing was found again.
    else if (status !== 'format_changed' || first.status === 'format_changed') first.status = status;
    else first.wide = Object.fromEntries(needed[u].map(p => [p, []]));
  }
  return out;
}

// What a platform's list becomes. Something found with the full name replaces it. Nothing found: keep the old rows (a search
// that suddenly answers nothing must not wipe what people judged), add what the wider words found, and clear after MISSES days.
function merge({full, wide}, old, state, {today, now, fromCache}) {
  if (full.length) return {rows: full, seen: new Set(full.map(r => r.key)), state: {miss: 0, foundAt: now}};
  const counts = !fromCache && state.missDay !== today, miss = (state.miss || 0) + (counts ? 1 : 0);
  const next = counts ? {...state, miss, missDay: today} : state;
  const same = (a, b) => a.key === b.key || (a.title === b.title && sellerKey(a.source, a.seller) === sellerKey(b.source, b.seller));
  // A listing the full name found before stays a full-name find when the wider words bring it back.
  const found = (wide || []).map(r => old.some(o => !o.flags.wide && same(o, r)) ? r : {...r, flags: {wide: true}});
  const kept = miss >= MISSES ? [] : old.filter(o => !(found.length && o.flags.wide) && !found.some(r => same(o, r)));
  return {rows: uniqueListings([...found, ...kept]), seen: new Set(found.map(r => r.key)), state: next};
}

const isRead = (found, source) => Object.entries(found).some(([u, r]) => usable(r) && UPSTREAMS[u].includes(source));

// When to look again. A source that failed: in an hour, that source only. momo's unreadable page: usually "no hits", so once
// more the next day, then like any other product; it never keeps the product in the hourly queue.
function nextCheck(found, state, now, rand) {
  // Nothing to compare: not scheduled at all (WANTED below), and due at once when a 網路價 is filled in.
  if (!Object.keys(found).length) return {nextRunAt: now, state: {retry: []}};
  const failed = Object.keys(found).filter(u => !usable(found[u]) && found[u].status !== 'format_changed');
  const unreadable = found.momo ? (found.momo.status === 'format_changed' ? (state.momoUnreadable || 0) + 1 : 0) : state.momoUnreadable || 0;
  const kept = {momoUnreadable: unreadable, ...(found.momo?.shape ? {momoShape: found.momo.shape} : {})};
  if (failed.length) return {nextRunAt: now + HOUR_MS, state: {...kept, retry: failed}};
  if (found.momo?.status === 'format_changed' && unreadable === 1) return {nextRunAt: randomRunTime(now, 1, 1, rand), state: {...kept, retry: ['momo']}};
  return {nextRunAt: randomRunTime(now, 7, 14, rand), state: {...kept, retry: []}};
}

// Only what changed is written. An unchanged row keeps its run_id: a page someone has open can still be judged.
function candidateWrites(DB, productId, runId, before, candidates) {
  const old = new Map(before.map(r => [`${r.source}\u001f${r.listing_key}`, r])), writes = [];
  for (const c of candidates) {
    const id = `${c.source}\u001f${c.key}`, r = old.get(id);
    old.delete(id);
    if (r && r.title === c.title && r.price === c.price && r.seller === c.seller && r.image === c.image && r.grp === c.group && r.parsed_json === c.parsedJson) {
      if (r.url !== c.url) writes.push(DB.prepare('UPDATE latest_candidates SET url=? WHERE product_id=? AND source=? AND listing_key=?').bind(c.url, productId, c.source, c.key));
      continue;
    }
    writes.push(DB.prepare('INSERT OR REPLACE INTO latest_candidates (product_id,source,listing_key,title,price,seller,url,image,grp,parsed_json,run_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind(productId, c.source, c.key, c.title, c.price, c.seller, c.url, c.image, c.group, c.parsedJson, runId));
  }
  return [...[...old.values()].map(r => DB.prepare('DELETE FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=?').bind(productId, r.source, r.listing_key)), ...writes];
}

const rowOf = r => ({source: r.source, key: r.listing_key, title: r.title, price: r.price, seller: r.seller, url: r.url, image: r.image, flags: flagsOf(JSON.parse(r.parsed_json))});

// Queries momo page 1 and Feebee once each (twice when the full name finds nothing), groups every listing with the stored
// judgments and writes the run, its observations and what changed in latest_candidates in one batch.
// A source that could not be read (throttled, blocked, failed) keeps its old list and is asked again in an hour, by itself.
export async function runTracked(env, productRow, trigger, {actor = null, now = Date.now(), rand = Math.random} = {}) {
  const {DB} = env;
  const product = toTracked(productRow);
  const state = JSON.parse(productRow.source_state_json || '{}');
  const started = new Date().toISOString();

  // Our own CY Web price at this check: refresh the cache and keep a snapshot copy with the run (CY Web stays the source).
  // Read first, because a platform whose 網路價 is blank or 0 is not compared, so it is not checked either (使用者 2026-12-13).
  const linked = product.cywebItemNo ? cacheFrom(product.cywebItemNo, await readCywebItem(env, product.cywebItemNo), new Date().toISOString()) : null;
  const ownPrices = product.cywebItemNo ? (linked?.prices ?? product.myPrices) : null;
  const compared = comparedPlatforms(ownPrices);
  const needed = Object.fromEntries(Object.entries(UPSTREAMS).map(([u, ps]) => [u, ps.filter(p => compared[p])]).filter(([, ps]) => ps.length));
  // A scheduled retry asks only the source that failed; the other one was just checked and keeps its result.
  const retry = trigger === 'schedule' ? (state.retry || []).filter(u => needed[u]) : [];
  const asked = retry.length ? Object.fromEntries(retry.map(u => [u, needed[u]])) : needed;
  const found = await search(env, product, asked);
  const statuses = Object.fromEntries(Object.keys(UPSTREAMS).map(u => [u, found[u]?.status ?? (needed[u] ? 'kept' : 'skipped')]));

  // Read after the lookups, so a judgment made while they ran is not lost.
  const stores = await ownStores(DB);
  const stored = (await DB.prepare('SELECT * FROM latest_candidates WHERE product_id=?').bind(product.id).all()).results;
  const runId = crypto.randomUUID();
  const observedAt = new Date().toISOString(), today = dayOf(observedAt);
  const nextState = {...state}, listings = [], seen = new Set();
  for (const [u, result] of Object.entries(found)) {
    if (!usable(result)) continue;
    for (const p of needed[u]) {
      const merged = merge({full: result.full[p], wide: result.wide?.[p]}, stored.filter(r => r.source === p).map(rowOf), state[p] || {},
        {today, now: observedAt, fromCache: result.fromCache});
      nextState[p] = {...merged.state, ...(result.wide ? {words: result.words} : {words: undefined})};
      // 自家賣場不列入候選、也不比價（使用者 2026-12-13）：名單上的賣場在這裡拿掉，人標成自家賣場的那一筆在分組時拿掉。
      listings.push(...merged.rows.filter(r => !isOwnStore(stores, p, r.seller)));
      for (const key of merged.seen) seen.add(`${p}\u001f${key}`);
    }
  }
  const {judgments, recheck, statements: carried} = await carryRecords(DB, product, listings, observedAt);
  const matches = await photoMatches(DB, product.id, linked?.photoId ?? product.cyweb.photoId);
  const candidates = [];
  for (const listing of listings) {
    const id = `${listing.source}\u001f${listing.key}`, judgment = judgments.get(id);
    // 酷澎經飛比看不到賣家，價格和我們的酷澎價一樣的可能就是自己的賣場：不直接計入，請人確認。
    const flags = {wide: Boolean(listing.flags?.wide), recheck: recheck.has(id) || Boolean(listing.flags?.recheck),
      maybeOwn: listing.source === 'coupang' && listing.price !== null && listing.price === ownPrices?.coupang};
    const c = groupCandidate(product, listing, judgment && judgmentOf(judgment), flags, matches);
    if (c.group === 'own') continue;
    candidates.push({...listing, group: c.group, parsedJson: JSON.stringify(parsedOf(c))});
  }

  const finished = new Date().toISOString();
  if (linked?.syncedAt) linked.syncedAt = finished;
  const snapshot = product.cywebItemNo ? JSON.stringify(ownPrices) : null;
  const schedule = nextCheck(found, state, now, rand);
  Object.assign(nextState, schedule.state);
  const checked = u => u in found && usable(found[u]) ? 1 : 0;
  const counted = candidates.filter(c => c.group === 'same' && c.price !== null && seen.has(`${c.source}\u001f${c.key}`));
  const statements = [
    DB.prepare(`INSERT INTO tracked_runs (id,product_id,started_at,finished_at,momo_status,feebee_status,trigger,my_prices_json)
      SELECT ?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM tracked_products WHERE id=? AND deleted_at IS NULL)`)
      .bind(runId,product.id,started,finished,statuses.momo,statuses.feebee,trigger,snapshot,product.id),
    DB.prepare("SELECT CASE WHEN changes()=0 THEN json('tracking_removed') ELSE 1 END"),
    ...carried,
    // Platforms read this time get their new list; one that is not compared any more leaves 待確認 too; the rest stay.
    ...candidateWrites(DB, product.id, runId, stored.filter(r => !compared[r.source] || isRead(found, r.source)), candidates),
    ...counted.map(c => DB.prepare('INSERT INTO price_observations (run_id,product_id,source,listing_key,seller,title,price,url,observed_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(runId, product.id, c.source, c.key, c.seller, c.title, c.price, c.url, observedAt)),
    // 最近一次查價結果記在商品上，清單直接讀（migrations/0011）；沒查到可用結果的平台保留上次可用時間，沿用的來源不改狀態。
    DB.prepare(`UPDATE tracked_products SET last_run_at=?, next_run_at=?,
      last_momo_status=COALESCE(?,last_momo_status), last_feebee_status=COALESCE(?,last_feebee_status), source_state_json=?,
      last_momo_ok_at=CASE WHEN ? THEN ? ELSE last_momo_ok_at END, last_feebee_ok_at=CASE WHEN ? THEN ? ELSE last_feebee_ok_at END WHERE id=?`)
      .bind(now, schedule.nextRunAt, statuses.momo === 'kept' ? null : statuses.momo, statuses.feebee === 'kept' ? null : statuses.feebee, JSON.stringify(nextState),
        checked('momo'), finished, checked('feebee'), finished, product.id),
    ...(linked ? [cacheStatement(DB, product.id, product.cywebItemNo, linked)] : [])
  ];
  if (actor) statements.push(auditStmt(DB, actor, finished, 'tracked.run', product.id, null, {name: product.name, model: product.model, momo: statuses.momo, feebee: statuses.feebee}));
  // A product may be removed while the external lookups are in flight.
  try { await DB.batch(statements); } catch (error) {
    if (!String(error.message).includes('malformed JSON')) throw error;
    const live = await DB.prepare('SELECT id FROM tracked_products WHERE id=? AND deleted_at IS NULL').bind(product.id).first();
    if (live) throw error;
    if (actor) throw new ApiError(404,'找不到這個追蹤商品');
    return null;
  }
  return {runId, momoStatus: statuses.momo, feebeeStatus: statuses.feebee, nextRunAt: schedule.nextRunAt, sameCount: counted.length};
}

// 只查有填網路價的商品（使用者 2026-12-28：「比價不管分類，只比有填寫網路價的」）。網路價都清掉的商品只再跑一次，把舊候選拿掉，不查任何網站。
const WANTED = `(my_price_shopee>0 OR my_price_momo>0 OR my_price_coupang>0
  OR (cyweb_item_no<>'' AND EXISTS(SELECT 1 FROM latest_candidates c WHERE c.product_id=tracked_products.id)))`;

// Cron entry (every ten minutes): only 08:00-22:00 Taipei, at most one due product per tick. The provisional next_run_at both claims
// the product against an overlapping tick and retries it in an hour if the run dies midway.
export async function runScheduled(env, {now = Date.now(), rand = Math.random} = {}) {
  if (!inRunWindow(now) || !fetcherConfigured(env)) return null;
  const row = await env.DB.prepare(`SELECT * FROM tracked_products WHERE active=1 AND deleted_at IS NULL AND next_run_at<=? AND ${WANTED} ORDER BY next_run_at LIMIT 1`).bind(now).first();
  if (!row) return null;
  const claim = await env.DB.prepare('UPDATE tracked_products SET next_run_at=? WHERE id=? AND deleted_at IS NULL AND next_run_at=?').bind(now + HOUR_MS, row.id, row.next_run_at).run();
  if (!claim.meta.changes) return null;
  const result = await runTracked(env,row,'schedule',{now,rand});
  return result && {id:row.id,...result};
}
