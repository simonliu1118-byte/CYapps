import {candidateJoin,candidateCols,currentItem,stopJudges,taskById} from './grok-store.js';
// Tracked products API: CRUD with revision checks, own selling price read from CY Web (by CY Web 品號, src/cyweb.js), manual judgments,
// list / detail with the per-platform comparison and trend chart data, and manual run. Every write is audited in the same D1 batch.
import {ApiError, json, readBody} from './http.js';
import {auditStmt} from './audit.js';
import {normalizeKeyword} from './search.js';
import {sanitizeAttributes, normalize} from '../public/catalog-core.js';
import {validateLink} from '../public/core.js';
import {PLATFORMS, buildChart, compareAll, conversionLabel, conversionOf, convertedPrices, countedPrices, attentionOf, dayOf, listingId, manualCounts, pageCheckCounts, withPageChecks} from '../public/compare.js';
import {classifyListing, judgmentOf, normalizeUnit, parsedOf} from './grouping.js';
import {randomRunTime, runTracked, toTracked} from './tracking-run.js';
import {handleManual, toManual} from './manual.js';
import {confirmedPrices, handleVariantPrices} from './variant.js';
import {handlePageChecks, pageChecks} from './page-checks.js';
import {isAdmin} from './trash.js';
import {cacheFrom, cacheStatement, myPriceChanges, normalizeItemNo, readCywebItem, readCywebItems, readCywebPriceChanges, sameCache, validItemNo} from './cyweb.js';

const VERDICTS = ['same', 'other_package', 'not_same', 'own'];
const conflict = () => new ApiError(409, '資料已被他人更新，請重新整理');

function price(value, label) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0 || n > 1e9) throw new ApiError(400, `${label}需為 0 到 1,000,000,000 的數字`);
  return Math.round(n * 100) / 100;
}

function quantityAndUnit(body) {
  const quantity = Number(body.packageQuantity ?? body.quantity);
  const unit = normalizeUnit(String(body.packageUnit ?? body.unit ?? '').trim().slice(0, 20));
  if (!(quantity > 0) || quantity > 100000 || !unit) throw new ApiError(400, '請填入包裝數量與單位');
  return {quantity, unit};
}

const optionalKeyword = value => String(value ?? '').trim() ? normalizeKeyword(value) : '';

function validated(body) {
  const name = String(body.name ?? '').trim();
  const model = normalize(body.model).slice(0, 80);
  if (!name || name.length > 200) throw new ApiError(400, '請填入商品名稱（200 字內）');
  // 型號可以留空（清單第 12 項）：沒有型號時每筆結果都先待確認，由人或 Grok 判斷。
  const {quantity, unit} = quantityAndUnit(body);
  // 我的售價 is not taken from the form: it is read from CY Web by 品號.
  const myUrls = {};
  if (!validItemNo(body.cywebItemNo)) throw new ApiError(400, 'CY Web 品號格式不正確');
  for (const p of PLATFORMS) {
    try { myUrls[p] = validateLink(body.myUrls?.[p]); } catch (error) { throw new ApiError(400, error.message); }
  }
  return {
    name, model, attributes: sanitizeAttributes(body.attributes), packageQuantity: quantity, packageUnit: unit,
    cywebItemNo: normalizeItemNo(body.cywebItemNo),
    keyword: normalizeKeyword(body.keyword), momoKeyword: optionalKeyword(body.momoKeyword), feebeeKeyword: optionalKeyword(body.feebeeKeyword),
    myUrls, active: body.active !== false, isTest: body.isTest === true
  };
}

// An other-package candidate as compare.js converts it.
const convertible = c => ({source: c.source, price: c.price, quantity: c.parsed.quantity, unit: c.parsed.unit, boxCount: c.parsed.boxCount, contentQuantity: c.parsed.contentQuantity});
export const toCandidate = row => ({runId:row.run_id, grok:row.grok_id ? {taskId:row.grok_id,status:row.grok_status,result:JSON.parse(row.grok_result)} : null, source: row.source, listingKey: row.listing_key, title: row.title, price: row.price, seller: row.seller, url: row.url, group: row.grp, parsed: JSON.parse(row.parsed_json)});
const auditFields = p => ({name: p.name, model: p.model, attributes: p.attributes, packageQuantity: p.packageQuantity, packageUnit: p.packageUnit, cywebItemNo: p.cywebItemNo, keyword: p.keyword, momoKeyword: p.momoKeyword, feebeeKeyword: p.feebeeKeyword, myUrls: p.myUrls, active: p.active, isTest: p.isTest});

// One CY Web 品號 ↔ one tracked product (使用者 2026-12-13); the trash does not count.
async function takenBy(DB, itemNo, exceptId = '') {
  if (!itemNo) return null;
  return DB.prepare('SELECT id,name FROM tracked_products WHERE cyweb_item_no=? AND deleted_at IS NULL AND id<>?').bind(itemNo, exceptId).first();
}
const taken = row => new ApiError(409, `CY Web 品號已由「${row.name}」追蹤，一個品號只能對應一件追蹤商品`);

// Setting or changing the 品號 reads CY Web at once, so a wrong 品號 is caught in the form.
async function linkedCache(env, itemNo, now, exceptId = '') {
  if (!itemNo) return cacheFrom('', null, now);
  const tracked = await takenBy(env.DB, itemNo, exceptId);
  if (tracked) throw taken(tracked);
  const result = await readCywebItem(env, itemNo);
  if (result.status === 'not_found') throw new ApiError(400, 'CY Web 找不到這個品號');
  if (result.status !== 'ok') throw new ApiError(503, '暫時讀不到 CY Web，請稍後再試');
  return cacheFrom(itemNo, result, now);
}

// Reads CY Web for these rows, refreshes the cached prices that changed, and marks each row live or not.
async function syncRows(env, rows) {
  const linked = rows.filter(r => r.cyweb_item_no);
  if (!linked.length) return rows;
  const found = await readCywebItems(env, linked.map(r => r.cyweb_item_no));
  if (!found) return rows.map(r => r.cyweb_item_no ? {...r, cyweb_live: false} : r);
  const now = new Date().toISOString(), writes = [];
  const out = rows.map(r => {
    if (!r.cyweb_item_no) return r;
    const item = found.get(r.cyweb_item_no);
    const cache = cacheFrom(r.cyweb_item_no, item ? {status: 'ok', item} : {status: 'not_found'}, now);
    if (!sameCache(r, cache)) writes.push(cacheStatement(env.DB, r.id, r.cyweb_item_no, cache));
    return {...r, my_price_shopee: cache.prices.shopee, my_price_momo: cache.prices.momo, my_price_coupang: cache.prices.coupang,
      cyweb_status: cache.status, cyweb_synced_at: cache.syncedAt, cyweb_live: true};
  });
  // Only the read time changed: not worth a write on every page view.
  if (writes.length) await env.DB.batch(writes);
  return out;
}

async function getProduct(DB, id) {
  const row = await DB.prepare('SELECT * FROM tracked_products WHERE id=? AND deleted_at IS NULL').bind(id).first();
  if (!row) throw new ApiError(404, '找不到這個追蹤商品');
  return row;
}

export async function list(env) {
  const {DB} = env;
  const products = (await syncRows(env, (await DB.prepare('SELECT * FROM tracked_products WHERE deleted_at IS NULL ORDER BY name, id').all()).results)).map(toTracked);
  const same = new Map(), other = new Map();
  for (const r of (await DB.prepare("SELECT product_id, source, listing_key, price, grp, parsed_json FROM latest_candidates WHERE grp IN ('same','other') AND price IS NOT NULL").all()).results) {
    if (r.grp === 'same') same.set(r.product_id, [...(same.get(r.product_id) || []), {source: r.source, key: r.listing_key, price: r.price}]);
    else other.set(r.product_id, [...(other.get(r.product_id) || []), {source: r.source, key: r.listing_key, price: r.price, parsed: JSON.parse(r.parsed_json)}]);
  }
  const confirmed = await confirmedPrices(DB), checked = await pageChecks(DB);
  const manual = new Map();
  for (const r of (await DB.prepare('SELECT * FROM manual_comparisons').all()).results) manual.set(r.product_id, [...(manual.get(r.product_id) || []), toManual(r)]);
  const pending = new Map((await DB.prepare("SELECT product_id, COUNT(*) n FROM latest_candidates WHERE grp='pending' GROUP BY product_id").all()).results.map(r => [r.product_id, r.n]));
  const latest = new Map((await DB.prepare(`WITH history AS (
    SELECT product_id,momo_status,feebee_status,
      max(CASE WHEN momo_status IN ('ok','no_match','no_price') THEN finished_at END) OVER (PARTITION BY product_id) AS momoAt,
      max(CASE WHEN feebee_status IN ('ok','no_match','no_price') THEN finished_at END) OVER (PARTITION BY product_id) AS feebeeAt,
      row_number() OVER (PARTITION BY product_id ORDER BY started_at DESC,rowid DESC) AS n FROM tracked_runs)
    SELECT * FROM history WHERE n=1`).all()).results.map(row=>[row.product_id,row]));
  const today = dayOf(new Date().toISOString());
  return products.map(p => {
    const checks = checked.get(p.id);
    const {pricesBy} = countedPrices(withPageChecks(same.get(p.id) || [], checks, today), confirmed.get(p.id));
    const converted = convertedPrices(p, withPageChecks(other.get(p.id) || [], checks, today).map(convertible));
    const platforms = compareAll({myPrices: p.myPrices, pricesBy, convertedBy: converted, manual: manual.get(p.id) || [], today});
    return {...p, freshness:latest.get(p.id) ?? null, platforms, attention: attentionOf(platforms), pendingCount: pending.get(p.id) || 0};
  });
}

// 換算說明，例如「2 盒×200 片 $180 → 每盒 $90」；沒辦法換算的（例如不知道盒數）不標。
// With a counted 頁面核對價 the conversion uses the page price.
function withConversion(product, c, price = c.price) {
  const conv = conversionOf(product, convertible({...c, price}));
  return conv ? {...c, conversion: {price: conv.price, boxes: conv.boxes, content: conv.content, label: conversionLabel(product, conv, price)}} : c;
}

async function detail(env, id) {
  const {DB} = env;
  const row = await getProduct(DB, id);
  const [[synced], history] = await Promise.all([syncRows(env, [row]), readCywebPriceChanges(env, row.cyweb_item_no)]);
  const product = toTracked(synced);
  const today = dayOf(new Date().toISOString());
  const run = await DB.prepare('SELECT * FROM tracked_runs WHERE product_id=? ORDER BY started_at DESC LIMIT 1').bind(id).first();
  const candidates = (await DB.prepare(`SELECT c.*, ${candidateCols} FROM latest_candidates c ${candidateJoin} WHERE c.product_id=? ORDER BY c.grp,c.source,c.price,c.listing_key`).bind(id).all()).results.map(toCandidate);
  const manual = (await DB.prepare('SELECT * FROM manual_comparisons WHERE product_id=? ORDER BY checked_at DESC, created_at DESC').bind(id).all()).results.map(toManual);
  // 調價紀錄 lives only in CY Web; the snapshot taken at each check covers the chart when CY Web cannot be read.
  const snapshots = (await DB.prepare('SELECT finished_at, my_prices_json FROM tracked_runs WHERE product_id=? AND my_prices_json IS NOT NULL ORDER BY finished_at').bind(id).all()).results
    .map(r => ({at: r.finished_at, prices: JSON.parse(r.my_prices_json)}));
  const priceChanges = history ? [...history].reverse() : null;
  const observations = (await DB.prepare('SELECT run_id, source, listing_key, price, median_price, observed_at FROM price_observations WHERE product_id=? ORDER BY observed_at').bind(id).all()).results
    .map(r => ({runId: r.run_id, source: r.source, key: r.listing_key, at: r.observed_at, price: r.price, median: r.median_price}));
  const confirmed = (await confirmedPrices(DB, id)).get(id) || new Map();
  const checks = (await pageChecks(DB, id)).get(id) || new Map();
  const {pricesBy, variants} = countedPrices(withPageChecks(candidates.filter(c => c.group === 'same' && c.price !== null).map(c => ({source: c.source, key: c.listingKey, price: c.price})), checks, today), confirmed);
  const others = withPageChecks(candidates.filter(c => c.group === 'other' && c.price !== null).map(c => ({...c, key: c.listingKey})), checks, today);
  // 頁面核對價：candidate.price stays the search price; pageCheck says what the page showed and whether it counts now.
  const pageCheckOf = c => {
    const check = checks.get(listingId(c.source, c.listingKey));
    return check ? {...check, counted: pageCheckCounts(check, today)} : null;
  };
  // 標成自家賣場的商品不列入候選；這裡只列標題，讓人可以改回來（下次查價會再出現）。
  const ownListings = (await DB.prepare("SELECT source, listing_key, title_snapshot, decided_at FROM listing_judgments WHERE product_id=? AND verdict='own' ORDER BY source, decided_at").bind(id).all()).results
    .map(r => ({source: r.source, listingKey: r.listing_key, title: r.title_snapshot, decidedAt: r.decided_at}));
  return {
    product,
    platforms: compareAll({myPrices: product.myPrices, pricesBy, convertedBy: convertedPrices(product, others.map(convertible)), manual, today}),
    ownListings,
    chart: buildChart({observations, changes: myPriceChanges(history, snapshots), manual, confirmed}),
    today,
    priceChanges,
    // 第 19 項：variantPrice = 可能是規格價（不計入）；priceConfirmed = 有人確認過這個價格是真的。
    candidates: candidates.map(c => ({...c, pageCheck: pageCheckOf(c)})).map(c => {
      const page = c.pageCheck?.counted ? c.pageCheck : null;
      if (c.group === 'other') return page && !page.available ? c : withConversion(product, c, page ? page.price : c.price);
      if (c.group !== 'same') return c;
      return {...c, variantPrice: variants.has(listingId(c.source, c.listingKey)),
        priceConfirmed: c.price !== null && confirmed.get(listingId(c.source, c.listingKey)) === c.price};
    }),
    manual: manual.map(m => ({...m, counted: manualCounts(m, today)})),
    lastRun: run ? {startedAt: run.started_at, momoStatus: run.momo_status, feebeeStatus: run.feebee_status, trigger: run.trigger} : null
  };
}

export async function handleTrackingApi(request, env, url, actor) {
  const path = url.pathname;
  if (path !== '/api/tracked' && !path.startsWith('/api/tracked/')) return null;
  const {DB} = env;
  const method = request.method;
  try {
    if (path === '/api/tracked' && method === 'GET') return json({products: await list(env)});

    // 從 CY Web 帶入 and 價格觀測室?cyweb=<品號>: the CY Web item, and the tracked product already using this 品號.
    const lookup = path.match(/^\/api\/tracked\/cyweb\/([^/]+)$/);
    if (lookup && method === 'GET') {
      const itemNo = normalizeItemNo(decodeURIComponent(lookup[1]));
      if (!itemNo) throw new ApiError(400, 'CY Web 品號格式不正確');
      const [result, tracked] = await Promise.all([readCywebItem(env, itemNo), takenBy(DB, itemNo)]);
      return json({itemNo, status: result.status, item: result.item, trackedId: tracked?.id ?? null, trackedName: tracked?.name ?? null});
    }

    if (path === '/api/tracked' && method === 'POST') {
      const body = await readBody(request);
      const input = validated(body);
      if (input.isTest && !isAdmin(actor)) throw new ApiError(403, '只有管理員可以標記測試商品');
      const id = body.requestId ?? crypto.randomUUID();
      if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) throw new ApiError(400,'新增識別碼無效');
      const now = new Date().toISOString();
      const nextRunAt = randomRunTime(Date.now(), 0, 7);
      const linked = await linkedCache(env, input.cywebItemNo, now, id);
      const statements = [
        DB.prepare('INSERT INTO tracked_products (id,name,model,attributes_json,package_quantity,package_unit,keyword,momo_keyword,feebee_keyword,my_price_shopee,my_price_momo,my_price_coupang,my_url_shopee,my_url_momo,my_url_coupang,cyweb_item_no,cyweb_status,cyweb_synced_at,active,is_test,next_run_at,revision,created_at,created_by,updated_at,updated_by) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?)')
          .bind(id, input.name, input.model, JSON.stringify(input.attributes), input.packageQuantity, input.packageUnit, input.keyword, input.momoKeyword, input.feebeeKeyword,
            linked.prices.shopee, linked.prices.momo, linked.prices.coupang, input.myUrls.shopee, input.myUrls.momo, input.myUrls.coupang, input.cywebItemNo,
            linked.status, linked.syncedAt, input.active ? 1 : 0, input.isTest ? 1 : 0, nextRunAt, now, actor.employeeId, now, actor.employeeId)
      ];
      if (body.grokDraftId) {
        statements.unshift(DB.prepare("UPDATE grok_tasks SET status='applied' WHERE id=? AND kind='draft' AND status='done' AND json_extract(conditions_json,'$.productId') IS NULL").bind(body.grokDraftId));
        // Abort this batch if another user has already used the same completion.
        statements.splice(1,0,DB.prepare("SELECT CASE WHEN changes()=0 THEN json('draft_conflict') ELSE 1 END"));
      }
      statements.push(auditStmt(DB, actor, now, 'tracked.create', id, null, auditFields(input)));
      try { await DB.batch(statements); }
      catch (error) {
        const existing=body.requestId && await DB.prepare('SELECT * FROM tracked_products WHERE id=? AND created_by=? AND deleted_at IS NULL').bind(id,actor.employeeId).first();
        if (existing) return json({product:toTracked(existing)});
        // Two people adding the same 品號 at once: the unique index stops the second.
        const other = String(error.message).includes('UNIQUE') && await takenBy(DB, input.cywebItemNo, id);
        if (other) throw taken(other);
        throw error;
      }
      return json({product: toTracked(await getProduct(DB, id))}, 201);
    }

    const pendingGroup = path.match(/^\/api\/tracked\/([^/]+)\/candidates$/);
    if (pendingGroup && method==='DELETE' && url.searchParams.get('group')==='pending') {
      const id = decodeURIComponent(pendingGroup[1]);
      const product = await getProduct(DB,id);
      const {items} = await readBody(request);
      if (!Array.isArray(items) || !items.length) throw new ApiError(400,'請提供待確認候選清單');
      const now = new Date().toISOString();
      const [removed] = await DB.batch([
        DB.prepare(`DELETE FROM latest_candidates WHERE product_id=? AND grp='pending'
          AND EXISTS(SELECT 1 FROM tracked_products WHERE id=? AND deleted_at IS NULL)
          AND (SELECT count(*) FROM latest_candidates WHERE product_id=? AND grp='pending')=?
          AND NOT EXISTS(
            SELECT 1 FROM latest_candidates c WHERE c.product_id=? AND c.grp='pending' AND NOT EXISTS(
              SELECT 1 FROM json_each(?) i WHERE json_extract(i.value,'$.source')=c.source
                AND json_extract(i.value,'$.listingKey')=c.listing_key AND json_extract(i.value,'$.runId')=c.run_id
            )
          )`).bind(id,id,id,items.length,id,JSON.stringify(items)),
        auditStmt(DB,actor,now,'candidate.clear_pending',id,null,{name:product.name,count:items.length},true),
        stopJudges(DB,id,now,{emptyOnly:true}),
        auditStmt(DB,actor,now,'grok.stop',id,null,{reason:'已無本輪待判讀候選'},true)
      ]);
      if (!removed.meta.changes) throw new ApiError(409,'待確認清單已更新，請重新整理後再清除');
      return json({removed:removed.meta.changes});
    }

    const deletion = path.match(/^\/api\/tracked\/([^/]+)\/candidates\/([^/]+)\/([^/]+)$/);
    if (deletion && method === 'DELETE') {
      const [id,source,key] = deletion.slice(1).map(decodeURIComponent);
      const product = await getProduct(DB,id);
      const {runId} = await readBody(request);
      // The audit names the product and the listing title, not only the long link (清單第 24 項).
      const listing = await DB.prepare('SELECT title FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=?').bind(id,source,key).first();
      const [removed] = await DB.batch([
        DB.prepare('DELETE FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=? AND run_id=?').bind(id,source,key,runId??null),
        auditStmt(DB,actor,new Date().toISOString(),'candidate.delete',id,null,{name:product.name,source,title:listing?.title ?? '',listingKey:key},true)
      ]);
      if (!removed.meta.changes) throw new ApiError(409,'清單已更新，請重新整理');
      return json({ok:true});
    }
    const variant = path.match(/^\/api\/tracked\/([^/]+)\/variant-prices$/);
    if (variant) return await handleVariantPrices(request, url, DB, actor, await getProduct(DB, decodeURIComponent(variant[1])));
    const pageCheck = path.match(/^\/api\/tracked\/([^/]+)\/page-checks$/);
    if (pageCheck) return await handlePageChecks(request, url, DB, actor, await getProduct(DB, decodeURIComponent(pageCheck[1])));
    const match = path.match(/^\/api\/tracked\/([^/]+)(?:\/(run|judgments|manual)(?:\/([^/]+))?)?$/);
    if (!match) return null;
    const id = decodeURIComponent(match[1]);
    const part = match[2];

    if (part === 'manual') return await handleManual(request, env, actor, await getProduct(DB, id), match[3] && decodeURIComponent(match[3]));

    if (!part && method === 'GET') return json(await detail(env, id));
    if (!part && method === 'DELETE') {
      const before = toTracked(await getProduct(DB, id));
      if (Number(url.searchParams.get('revision')) !== before.revision) throw conflict();
      const now = new Date().toISOString();
      const [removed] = await DB.batch([
        DB.prepare('UPDATE tracked_products SET deleted_at=?,active=0,revision=revision+1,updated_at=?,updated_by=? WHERE id=? AND revision=? AND deleted_at IS NULL')
          .bind(now,now,actor.employeeId,id,before.revision),
        auditStmt(DB,actor,now,'tracked.delete',id,auditFields(before),null,true),
        stopJudges(DB,id,now,{deletedRevision:before.revision + 1})
      ]);
      if (!removed.meta.changes) throw conflict();
      return json({ok:true});
    }

    if (!part && method === 'PUT') {
      const body = await readBody(request);
      const before = toTracked(await getProduct(DB, id));
      if (Number(body.revision) !== before.revision) throw conflict();
      // 我的售價 is never edited here: it is read from CY Web whenever the 品號 is set or changed.
      const input = validated(body);
      // 測試商品（清單第 26 項）只有管理員能標記或取消；別人編輯時沿用原本的標記。
      if (body.isTest === undefined) input.isTest = before.isTest;
      else if (input.isTest !== before.isTest && !isAdmin(actor)) throw new ApiError(403, '只有管理員可以標記測試商品');
      const now = new Date().toISOString();
      const relinked = input.cywebItemNo !== before.cywebItemNo ? await linkedCache(env, input.cywebItemNo, now, id) : null;
      // 編輯時也能用 Grok 補完（清單第 17 項）：補完只能用一次，而且要是這件商品的補完。
      const draft = body.grokDraftId ? [
        DB.prepare("UPDATE grok_tasks SET status='applied' WHERE id=? AND kind='draft' AND status='done' AND json_extract(conditions_json,'$.productId')=? AND EXISTS(SELECT 1 FROM tracked_products WHERE id=? AND revision=?)")
          .bind(body.grokDraftId, id, id, before.revision + 1),
        DB.prepare("SELECT CASE WHEN changes()=0 THEN json('draft_conflict') ELSE 1 END")
      ] : [];
      const [result] = await DB.batch([
        DB.prepare('UPDATE tracked_products SET name=?,model=?,attributes_json=?,package_quantity=?,package_unit=?,keyword=?,momo_keyword=?,feebee_keyword=?,my_url_shopee=?,my_url_momo=?,my_url_coupang=?,cyweb_item_no=?,active=?,is_test=?,revision=revision+1,updated_at=?,updated_by=? WHERE id=? AND revision=?')
          .bind(input.name, input.model, JSON.stringify(input.attributes), input.packageQuantity, input.packageUnit, input.keyword, input.momoKeyword, input.feebeeKeyword,
            input.myUrls.shopee, input.myUrls.momo, input.myUrls.coupang, input.cywebItemNo, input.active ? 1 : 0, input.isTest ? 1 : 0, now, actor.employeeId, id, before.revision),
        auditStmt(DB, actor, now, 'tracked.update', id, auditFields(before), auditFields(input), true),
        ...await regroupStatements(DB, id, input, before.revision + 1),
        ...draft,
        ...(relinked ? [DB.prepare(`UPDATE tracked_products SET my_price_shopee=?,my_price_momo=?,my_price_coupang=?,cyweb_status=?,cyweb_synced_at=?
          WHERE id=? AND revision=? AND cyweb_item_no=?`).bind(relinked.prices.shopee, relinked.prices.momo, relinked.prices.coupang, relinked.status,
          relinked.syncedAt, id, before.revision + 1, input.cywebItemNo)] : [])
      ]).catch(async error => {
        const other = String(error.message).includes('UNIQUE') && await takenBy(DB, input.cywebItemNo, id);
        throw other ? taken(other) : error;
      });
      if (!result.meta.changes) throw conflict();
      return json({product: toTracked(await getProduct(DB, id))});
    }


    if (part === 'run' && method === 'POST') {
      const row = await getProduct(DB, id);
      return json(await runTracked(env, row, 'manual', {actor}));
    }

    if (part === 'judgments' && (method === 'PUT' || method === 'DELETE')) {
      const body = method === 'PUT' ? await readBody(request) : {source: url.searchParams.get('source'), listingKey: url.searchParams.get('listingKey'),runId:url.searchParams.get('runId') ?? undefined};
      return await writeJudgment(DB, actor, id, method, body);
    }
  } catch (error) {
    if (String(error.message).includes('malformed JSON')) return json({error:'資料已更新，請重新整理'},409);
    if (error instanceof ApiError) return json({error: error.message}, error.status);
    throw error;
  }
  return null;
}

// After the model, spec or package changes, the listings of the latest run are grouped again at once instead of waiting
// for the next run (清單第 14 項). Each write only lands if the product update in the same batch did (revision check).
async function regroupStatements(DB, id, product, revision) {
  const judgments = new Map((await DB.prepare('SELECT * FROM listing_judgments WHERE product_id=?').bind(id).all()).results
    .map(j => [`${j.source}\u001f${j.listing_key}`, judgmentOf(j)]));
  const rows = (await DB.prepare('SELECT source, listing_key, title, grp, parsed_json FROM latest_candidates WHERE product_id=?').bind(id).all()).results;
  const writes = [];
  for (const row of rows) {
    const result = classifyListing(product, row.title, judgments.get(`${row.source}\u001f${row.listing_key}`));
    const parsed = JSON.stringify(parsedOf(result));
    if (result.group === 'own') {
      writes.push(DB.prepare(`DELETE FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=?
        AND EXISTS(SELECT 1 FROM tracked_products WHERE id=? AND revision=? AND deleted_at IS NULL)`).bind(id, row.source, row.listing_key, id, revision));
      continue;
    }
    if (result.group === row.grp && parsed === row.parsed_json) continue;
    writes.push(DB.prepare(`UPDATE latest_candidates SET grp=?, parsed_json=? WHERE product_id=? AND source=? AND listing_key=?
      AND EXISTS(SELECT 1 FROM tracked_products WHERE id=? AND revision=? AND deleted_at IS NULL)`)
      .bind(result.group, parsed, id, row.source, row.listing_key, id, revision));
  }
  return writes;
}

// 盒數與每盒片數（換算用，可留空）。
function optionalCount(value, label) {
  if (value === '' || value === null || value === undefined) return null;
  const n = Number(value);
  if (!(n > 0) || n > 100000) throw new ApiError(400, `${label}不正確`);
  return n;
}

export async function writeJudgment(DB, actor, id, method, body, expectedResult) {
  if (!PLATFORMS.includes(body.source)) throw new ApiError(400, '不支援的查詢來源');
  const row = await getProduct(DB, id);
  const product = toTracked(row);
  // 改回「不是自家賣場」：那筆已經不在候選裡，只刪標記，下次查價會再出現。
  if (method === 'DELETE') {
    const own = await DB.prepare("SELECT * FROM listing_judgments WHERE product_id=? AND source=? AND listing_key=? AND verdict='own'").bind(id, body.source, String(body.listingKey ?? '')).first();
    if (own) {
      const now = new Date().toISOString();
      await DB.batch([
        DB.prepare("DELETE FROM listing_judgments WHERE product_id=? AND source=? AND listing_key=? AND verdict='own'").bind(id, body.source, own.listing_key),
        auditStmt(DB, actor, now, 'judgment.delete', `${id}:${body.source}:${own.listing_key}`, {name: product.name, source: body.source, title: own.title_snapshot, verdict: 'own'}, null, true)
      ]);
      return json({ok: true, group: null});
    }
  }
  const candidate = await DB.prepare('SELECT * FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=?').bind(id, body.source, String(body.listingKey ?? '')).first();
  if (!candidate) throw new ApiError(404, '找不到這筆候選商品，請重新查價');
  if (body.runId!==undefined && body.runId!==candidate.run_id) throw conflict();
  const guard=DB.prepare("SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=? AND run_id=?) THEN json('stale_candidate') ELSE 1 END").bind(id,body.source,candidate.listing_key,candidate.run_id);
  const old = await DB.prepare('SELECT * FROM listing_judgments WHERE product_id=? AND source=? AND listing_key=?').bind(id, body.source, candidate.listing_key).first();
  const entity = `${id}:${body.source}:${candidate.listing_key}`;
  const now = new Date().toISOString();
  const label = {name: product.name, source: body.source, title: candidate.title};
  const before = old ? {...label, verdict: old.verdict, quantity: old.package_quantity, unit: old.package_unit, boxCount: old.box_count ?? null, contentQuantity: old.content_quantity ?? null} : null;
  let judgment = null, group, parsed;
  if (method === 'PUT') {
    if (!VERDICTS.includes(body.verdict)) throw new ApiError(400, '判斷結果不正確');
    if (body.verdict === 'own' && body.grokTaskId) throw new ApiError(400, '判斷結果不正確');
    const other = body.verdict === 'other_package' ? quantityAndUnit(body) : {quantity: null, unit: ''};
    const boxCount = body.verdict === 'other_package' ? optionalCount(body.boxCount, '盒數') : null;
    const contentQuantity = body.verdict === 'other_package' ? optionalCount(body.contentQuantity, '每盒片數') : null;
    judgment = {verdict: body.verdict, packageQuantity: other.quantity, packageUnit: other.unit, boxCount, contentQuantity, titleSnapshot: candidate.title};
  } else if (!old) throw new ApiError(404, '找不到這筆判斷');
  const result = classifyListing(product, candidate.title, judgment);
  group = result.group;
  parsed = parsedOf(result);
  // 自家賣場不列入候選：標記後這筆直接從清單拿掉。
  const regroup = group === 'own'
    ? DB.prepare('DELETE FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=?').bind(id, body.source, candidate.listing_key)
    : DB.prepare('UPDATE latest_candidates SET grp=?, parsed_json=? WHERE product_id=? AND source=? AND listing_key=?').bind(group, JSON.stringify(parsed), id, body.source, candidate.listing_key);
  if (method === 'DELETE') {
    await DB.batch([guard,
      DB.prepare('DELETE FROM listing_judgments WHERE product_id=? AND source=? AND listing_key=?').bind(id, body.source, candidate.listing_key), regroup,
      auditStmt(DB, actor, now, 'judgment.delete', entity, before, null)
    ]);
    return json({ok: true, group});
  }
  const reviewWrites=[];
  let reviewedPrice;
  if (body.grokTaskId) {
    const task=await taskById(DB,body.grokTaskId);
    if(task.product_id!==id || task.status==='discarded') throw new ApiError(404,'任務商品不符');
    const {item}=await currentItem(DB,task,body.source,body.listingKey);
    if(item.status!=='answered' || (expectedResult!==undefined && item.result_json!==expectedResult)) throw conflict();
    reviewedPrice=body.price==null ? null : price(body.price,'選項價格');
    const review={verdict:body.verdict,packageQuantity:judgment.packageQuantity,packageUnit:judgment.packageUnit,boxCount:judgment.boxCount,contentQuantity:judgment.contentQuantity,price:reviewedPrice};
    reviewWrites.push(DB.prepare(`UPDATE grok_task_items SET status='reviewed',review_json=?,reviewed_at=?,reviewed_by=?
      WHERE task_id=? AND source=? AND listing_key=? AND status='answered' AND result_json=?
      AND EXISTS(SELECT 1 FROM grok_tasks WHERE id=grok_task_items.task_id AND status<>'discarded')
      AND EXISTS(SELECT 1 FROM latest_candidates WHERE product_id=? AND source=? AND listing_key=? AND run_id=?)
      AND EXISTS(SELECT 1 FROM tracked_products WHERE id=? AND deleted_at IS NULL AND model=? AND attributes_json=? AND package_quantity=? AND package_unit=?)`)
      .bind(JSON.stringify(review),now,actor.employeeId,task.id,body.source,body.listingKey,item.result_json,id,body.source,body.listingKey,item.run_id,id,row.model,row.attributes_json,row.package_quantity,row.package_unit),
      DB.prepare("SELECT CASE WHEN changes()=0 THEN json('review_conflict') ELSE 1 END"));
    if(body.verdict==='same') {
      reviewWrites.push(DB.prepare('UPDATE latest_candidates SET price=? WHERE product_id=? AND source=? AND listing_key=?').bind(reviewedPrice,id,body.source,body.listingKey));
      if(reviewedPrice!==null) {
        const original=JSON.parse(item.result_json);
        const run = await DB.prepare('SELECT finished_at FROM tracked_runs WHERE product_id=? AND id=?').bind(id,item.run_id).first();
        reviewWrites.push(DB.prepare('DELETE FROM price_observations WHERE run_id=? AND product_id=? AND source=? AND listing_key=?').bind(item.run_id,id,body.source,body.listingKey),
          DB.prepare('INSERT INTO price_observations(run_id,product_id,source,listing_key,seller,title,price,url,observed_at) VALUES(?,?,?,?,?,?,?,?,?)')
            .bind(item.run_id,id,body.source,body.listingKey,original.seller||candidate.seller,candidate.title,reviewedPrice,original.url||candidate.url,run?.finished_at || original.checkedAt));
      }
    }
    reviewWrites.push(auditStmt(DB,actor,now,'grok.review',task.id,null,{...label,...review}));
  }
  await DB.batch([guard,...reviewWrites,
    DB.prepare(`INSERT INTO listing_judgments (product_id,source,listing_key,verdict,package_quantity,package_unit,box_count,content_quantity,title_snapshot,decided_at,decided_by) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(product_id,source,listing_key) DO UPDATE SET verdict=excluded.verdict,package_quantity=excluded.package_quantity,package_unit=excluded.package_unit,box_count=excluded.box_count,content_quantity=excluded.content_quantity,title_snapshot=excluded.title_snapshot,decided_at=excluded.decided_at,decided_by=excluded.decided_by`)
      .bind(id, body.source, candidate.listing_key, judgment.verdict, judgment.packageQuantity, judgment.packageUnit, judgment.boxCount, judgment.contentQuantity, judgment.titleSnapshot, now, actor.employeeId),
    regroup,
    auditStmt(DB, actor, now, 'judgment.update', entity, before, {...label, verdict: judgment.verdict, quantity: judgment.packageQuantity, unit: judgment.packageUnit, boxCount: judgment.boxCount, contentQuantity: judgment.contentQuantity})
  ]);
  return json({ok: true, group});
}
