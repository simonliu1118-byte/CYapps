// Pure comparison rules shared by the Worker and the browser (WO-1.4.0 §2.4, §2.7): per-platform comparison of own price
// against the market, attention ordering, manual comparison window, and the data behind the trend chart.
import {calcStats} from './catalog-core.js';
import {localTime} from './core.js';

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
    if (r.price < stats.median * (1 - VARIANT_BELOW) && confirmed.get(id) !== r.price) found.add(id);
  }
  return found;
}
// {platform: [price]} of the rows that count toward the comparison (option prices left out), and the Set of those left out.
export function countedPrices(rows, confirmed) {
  const variants = variantPrices(rows, confirmed), pricesBy = {};
  for (const r of rows) if (r.price !== null && r.price !== undefined && !variants.has(listingId(r.source, r.key))) (pricesBy[r.source] ||= []).push(r.price);
  return {pricesBy, variants};
}

// prices: same-spec prices from the latest check of this platform; manual: this platform's manual comparisons.
// manualDay is the date of the manual comparison that gives the lowest price, when no checked price is as low (清單第 23 項).
export function comparePlatform({mine, prices, manual, today}) {
  const counted = manual.filter(r => manualCounts(r, today));
  const stats = calcStats([...prices, ...counted.map(r => r.price)]);
  const gap = gapOf(mine, stats?.median);
  const fromManual = stats && !prices.some(p => p <= stats.min) ? counted.filter(r => r.price === stats.min).map(r => r.checkedAt).sort().at(-1) : null;
  return {mine: mine ?? null, min: stats?.min ?? null, median: stats?.median ?? null, count: stats?.count ?? 0, gap, warn: isWarn(gap), manualDay: fromManual ?? null};
}

// myPrices: {shopee, momo, coupang}; pricesBy: {platform: [price]}; manual: all manual comparisons of the product.
export const compareAll = ({myPrices, pricesBy, manual, today}) => Object.fromEntries(PLATFORMS.map(p => [p,
  comparePlatform({mine: myPrices[p], prices: pricesBy[p] || [], manual: manual.filter(r => r.platform === p), today})]));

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
