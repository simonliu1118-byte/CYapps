// Pure comparison rules shared by the Worker and the browser (WO-1.4.0 §2.4, §2.7): per-platform comparison of own price
// against the market, attention ordering, manual comparison window, and the data behind the trend chart.
import {calcStats, parseTitle} from './catalog-core.js';
import {localTime, money} from './core.js';

export const PLATFORMS = ['shopee', 'momo', 'coupang'];
export const PLATFORM_LABEL = {shopee: '蝦皮', momo: 'momo', coupang: '酷澎', other: '其他'};
export const PLATFORM_COLOR = {shopee: '#EE4D2D', momo: '#B5179E', coupang: '#346AFF'};
export const MANUAL_DAYS = 30;
const WARN_PERCENT = 5;

const DAY_MS = 86400000;
export const dayOf = iso => localTime(iso).slice(0, 10);                 // Taipei calendar day of an ISO timestamp
export const dayNumber = day => Date.parse(`${day}T00:00:00Z`) / DAY_MS;  // whole days since the epoch of a YYYY-MM-DD

// A manual comparison counts toward its platform only within the last 30 days; "other" is listed but never counted.
export const manualCounts = (row, today) => PLATFORMS.includes(row.platform) && dayNumber(today) - dayNumber(row.checkedAt) <= MANUAL_DAYS;

// (mine - market) / market, or null when either side is missing. The market price is the same-spec median
// (使用者 2026-12-13：比中位數，不是最低價；總有人開不賺錢的價格).
export const gapOf = (mine, market) => mine === null || mine === undefined || market === null || market === undefined || market <= 0 ? null : (mine - market) / market;
// "+5% or more above the median" is judged on the rounded percentage that is shown (one decimal).
export const isWarn = gap => gap !== null && Math.round(gap * 1000) >= WARN_PERCENT * 10;

// 可能是規格價（清單第 19 項）：同規格價格比中位數低三成以上的，多半是多規格商品的最低選項價（例如蝦皮 $1），
// 標出來、不算進最低價；人確認過「這個價格是真的」就照常計入，價格變了要再確認。
export const VARIANT_BELOW = 0.3;
export const listingId = (source, key) => `${source}\u001f${key}`;
// rows: same-spec priced rows of one check, all platforms together [{source, key, price}];
// confirmed: Map listingId → the price a person confirmed. Returns the Set of listingIds that may be an option price.
export function variantPrices(rows, confirmed = new Map()) {
  const priced = rows.filter(r => r.price !== null && r.price !== undefined);
  const stats = calcStats(priced.map(r => r.price));
  const found = new Set();
  if (!stats || stats.count < 2) return found;
  for (const r of priced) {
    const id = listingId(r.source, r.key);
    // 頁面核對價是人在商品頁看到的現價，不會是搞錯的規格價。
    if (!r.pageChecked && r.price < stats.median * (1 - VARIANT_BELOW) && confirmed.get(id) !== r.price) found.add(id);
  }
  return found;
}
// {platform: [price]} of the rows that count toward the comparison (option prices left out), and the Set of those left out.
export function countedPrices(rows, confirmed) {
  const variants = variantPrices(rows, confirmed), pricesBy = {};
  for (const r of rows) if (r.price !== null && r.price !== undefined && !variants.has(listingId(r.source, r.key))) (pricesBy[r.source] ||= []).push(r.price);
  return {pricesBy, variants};
}

// 頁面核對價（使用者 2026-12-14：「蝦皮頁面就是真正的真實數據」「飛比是撈資料可能會有時間差」）：人在商品頁看到的現價，
// 核對日起 30 天內取代查價結果的價格；標「頁面上已沒有這個選項」的，這 30 天內不計入。
export const PAGE_CHECK_DAYS = MANUAL_DAYS;
export const pageCheckCounts = (check, today) => Boolean(check) && dayNumber(today) - dayNumber(check.checkedOn) <= PAGE_CHECK_DAYS;
// rows: [{source, key, price, ...}]; checks: Map listingId → {available, price, checkedOn}. Returns the rows with the checked
// price in place (pageChecked: true), leaving out the rows marked gone; expired checks change nothing.
export function withPageChecks(rows, checks = new Map(), today) {
  const out = [];
  for (const r of rows) {
    const check = checks.get(listingId(r.source, r.key));
    if (!pageCheckCounts(check, today)) out.push(r);
    else if (check.available) out.push({...r, price: check.price, pageChecked: true});
  }
  return out;
}

// 換算價（使用者 2026-12-13）：一個平台同規格不到 3 筆（含 30 天內的手動比價）時，把其他包裝換算成我們的規格一起算
// 中位數，例如 2 盒 $180 算每盒 $90、100 片 $59 算 200 片 $118。大包裝不另外打折，直接平均。換算筆數另外標示。
export const MIN_SAME = 3;
const CONTENT_KEYS = ['入數', '片數', '內容量'];
const unitOf = unit => parseTitle(`1${unit ?? ''}`).unit || String(unit ?? '').trim();
// 每個包裝裡有多少（例如 1 盒 200 片的「200 片」），取自規格屬性「入數」。label 保留原本寫的單位（片）。
// named：沒填「入數」時改看品名，例如「酒精棉片(200入)」。只在已經知道賣場每盒幾片時用；品名寫了兩種以上，或單位就是
// 我們的包裝單位時，不猜。
export function contentOf(product, {named: useName = false} = {}) {
  for (const key of CONTENT_KEYS) {
    const raw = String(product.attributes?.[key] ?? '').trim();
    const m = raw.match(/^(\d+(?:\.\d+)?)\s*(\S+)$/);
    if (!m) continue;
    const quantity = Number(m[1]), unit = unitOf(m[2]);
    if (quantity > 0 && unit) return {quantity, unit, label: m[2]};
  }
  if (!useName) return null;
  const named = [...String(product.name ?? '').normalize('NFKC').replace(/<[^>]*>/g, ' ').matchAll(/(\d+)\s*([片入張支粒顆枚])/g)];
  if (new Set(named.map(m => m[1])).size !== 1 || !(Number(named[0][1]) > 0)) return null;
  const unit = unitOf(named[0][2]);
  return unit === unitOf(product.packageUnit) ? null : {quantity: Number(named[0][1]), unit, label: named[0][2]};
}
// c: an other-package listing {price, quantity, unit, boxCount, contentQuantity} (quantity/unit = its package as judged).
// boxCount = 幾盒（我們的包裝單位）, contentQuantity = 每盒幾片. Without them, a package in our unit counts as that many of
// ours, and a package in our content unit (片) as one box of that much. Returns null when it cannot be converted.
export function conversionOf(product, c) {
  if (c.price === null || c.price === undefined || !(c.price > 0)) return null;
  const ours = contentOf(product, {named: c.contentQuantity > 0}), packUnit = unitOf(product.packageUnit), unit = unitOf(c.unit);
  let boxes = c.boxCount > 0 ? c.boxCount : null, content = c.contentQuantity > 0 ? c.contentQuantity : null;
  if (!boxes) {
    if (unit && unit === packUnit && c.quantity > 0) boxes = c.quantity;
    else if (ours && unit === ours.unit && c.quantity > 0) { boxes = 1; content ??= c.quantity; }
    else return null;
  }
  const factor = ours && content ? product.packageQuantity * ours.quantity / (boxes * content) : product.packageQuantity / boxes;
  if (!Number.isFinite(factor) || !(factor > 0)) return null;
  return {boxes, content: content ?? ours?.quantity ?? null, packUnit, contentLabel: ours?.label ?? '', price: Math.round(c.price * factor)};
}
// 「2 盒×200 片 $180 → 每盒 $90」
export function conversionLabel(product, conv, original) {
  const unit = conv.contentLabel;
  const spec = conv.boxes !== 1 || conv.content === null || !unit
    ? `${conv.boxes} ${conv.packUnit}${conv.content !== null && unit ? `×${conv.content} ${unit}` : ''}` : `${conv.content} ${unit}`;
  const target = product.packageQuantity === 1 ? `每${conv.packUnit}` : `${product.packageQuantity} ${conv.packUnit}`;
  return `${spec} ${dollars(original)} → ${target} ${dollars(conv.price)}`;
}
// 換算標示用短寫：整數不帶小數（$180），其他照常。
const dollars = v => Number.isInteger(v) ? `$${v.toLocaleString('en-US')}` : money(v);
// rows: other-package candidates [{source, price, quantity, unit, boxCount, contentQuantity}] → {platform: [converted price]}.
export function convertedPrices(product, rows) {
  const by = {};
  for (const r of rows) {
    const conv = conversionOf(product, r);
    if (conv && PLATFORMS.includes(r.source)) (by[r.source] ||= []).push(conv.price);
  }
  return by;
}

// prices: same-spec prices from the latest check of this platform; manual: this platform's manual comparisons;
// converted: converted other-package prices, used only when there are fewer than MIN_SAME same-spec prices.
// manualDay is the date of the manual comparison that gives the lowest price, when no checked price is as low (清單第 23 項).
export function comparePlatform({mine, prices, converted = [], manual, today}) {
  const counted = manual.filter(r => manualCounts(r, today));
  const sameCount = prices.length + counted.length;
  const used = sameCount < MIN_SAME ? converted : [];
  const stats = calcStats([...prices, ...used, ...counted.map(r => r.price)]);
  const gap = gapOf(mine, stats?.median);
  const fromManual = stats && ![...prices, ...used].some(p => p <= stats.min) ? counted.filter(r => r.price === stats.min).map(r => r.checkedAt).sort().at(-1) : null;
  return {mine: mine ?? null, min: stats?.min ?? null, median: stats?.median ?? null, count: stats?.count ?? 0, convertedCount: used.length,
    gap, warn: isWarn(gap), manualDay: fromManual ?? null};
}

// myPrices: {shopee, momo, coupang}; pricesBy / convertedBy: {platform: [price]}; manual: all manual comparisons of the product.
export const compareAll = ({myPrices, pricesBy, convertedBy = {}, manual, today}) => Object.fromEntries(PLATFORMS.map(p => [p,
  comparePlatform({mine: myPrices[p], prices: pricesBy[p] || [], converted: convertedBy[p] || [], manual: manual.filter(r => r.platform === p), today})]));

// 飛比突然大量回「沒有結果」時，多半是來源出問題，不是商品沒人賣（2026-12-26 起發生過，三天後才由人發現）。看最近有查價的那一天：
// 至少查了 10 件，而且過半沒有結果，就提醒。只看完整品名的結果，放寬再找到的也算沒有結果。
export function searchHealth(products, {least = 10, share = 0.5} = {}) {
  const days = new Map();
  for (const p of products) {
    if (!p.freshness?.feebeeAt || !['shopee', 'coupang'].some(k => p.myPrices?.[k] > 0)) continue;
    const day = dayOf(p.freshness.feebeeAt), at = days.get(day) || {day, checked: 0, missed: 0};
    at.checked++;
    if (['shopee', 'coupang'].filter(k => p.myPrices[k] > 0).every(k => p.search?.[k]?.miss > 0)) at.missed++;
    days.set(day, at);
  }
  const latest = [...days.values()].sort((a, b) => a.day < b.day ? 1 : -1)[0];
  return latest && latest.checked >= least && latest.missed / latest.checked > share ? latest : null;
}

// Largest positive gap over the three platforms (0 when none is above the market).
export const attentionOf = platforms => Math.max(0, ...PLATFORMS.map(p => platforms[p].gap ?? 0));
export const needsAttention = platforms => PLATFORMS.some(p => platforms[p].warn);
// 最需要注意: largest positive gap first, then more pending candidates, then name.
export const byAttention = (a, b) => b.attention - a.attention || b.pendingCount - a.pendingCount || a.name.localeCompare(b.name, 'zh-TW');

const bySecond = (a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0;
const series = map => [...map].sort(bySecond).map(([day, value]) => ({day, value}));

// observations: same-spec price rows [{runId, source, key, at, price}]; changes: [{platform, at, newPrice}];
// manual: [{platform, checkedAt, price, seller}]; confirmed: as for variantPrices. Days are Taipei dates; the last value
// of a day wins. Option prices of each run are left out of the lines, as they are left out of the comparison.
// A row with `median` is a daily summary of older history (src/retention.js): its price is that day's lowest.
export function buildChart({observations, changes, manual, confirmed = new Map()}) {
  const byRun = new Map();
  for (const o of observations.filter(o => o.median == null)) byRun.set(o.runId, [...(byRun.get(o.runId) || []), o]);
  const kept = [...byRun.values()].flatMap(list => {
    const variants = variantPrices(list, confirmed);
    return list.filter(o => !variants.has(listingId(o.source, o.key)));
  });
  const summaries = observations.filter(o => o.median != null);
  const platforms = {};
  for (const platform of PLATFORMS) {
    const runs = new Map();
    for (const o of kept.filter(o => o.source === platform)) {
      const run = runs.get(o.runId) || {at: o.at, prices: []};
      run.prices.push(o.price);
      runs.set(o.runId, run);
    }
    const points = [...runs.values()].map(run => ({at: run.at, ...calcStats(run.prices)}))
      .concat(summaries.filter(o => o.source === platform).map(o => ({at: o.at, min: o.price, median: o.median})));
    const min = new Map(), median = new Map(), mine = new Map();
    for (const point of points.sort((a, b) => a.at < b.at ? -1 : 1)) {
      min.set(dayOf(point.at), point.min);
      median.set(dayOf(point.at), point.median);
    }
    for (const c of changes.filter(c => c.platform === platform).sort((a, b) => a.at < b.at ? -1 : 1)) mine.set(dayOf(c.at), c.newPrice);
    platforms[platform] = {min: series(min), median: series(median), mine: series(mine)};
  }
  return {
    platforms,
    manual: manual.filter(r => PLATFORMS.includes(r.platform)).map(r => ({platform: r.platform, day: r.checkedAt, price: r.price, seller: r.seller}))
      .sort((a, b) => a.day < b.day ? -1 : a.day > b.day ? 1 : 0)
  };
}

// Last point at or before `day` (carry-forward), or null when the series has not started yet.
export function valueAt(points, day) {
  let found = null;
  for (const p of points) if (p.day <= day) found = p;
  return found;
}
