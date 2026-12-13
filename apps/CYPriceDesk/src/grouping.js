// Pure grouping of one search listing against a tracked product (WO-1.3.0 §2.3 / §2.4).
// Titles are parsed with catalog-core.js parseTitle; this file only decides which group the result falls in.
import {parseTitle, normalize} from '../public/catalog-core.js';

// Unit aliases (卷→捲, PCS→入 ...) come from parseTitle, so a typed unit is normalised the same way.
export const normalizeUnit = unit => parseTitle(`1${unit}`).unit || normalize(unit);

// A listing_judgments row as classifyListing takes it.
export const judgmentOf = j => ({verdict: j.verdict, packageQuantity: j.package_quantity, packageUnit: j.package_unit,
  boxCount: j.box_count ?? null, contentQuantity: j.content_quantity ?? null, titleSnapshot: j.title_snapshot});
// What latest_candidates.parsed_json keeps of a classifyListing result (box / content feed the conversion in compare.js).
export const parsedOf = r => ({...r.parsed, quantity: r.quantity, unit: r.unit, reason: r.reason,
  ...(r.boxCount ? {boxCount: r.boxCount} : {}), ...(r.contentQuantity ? {contentQuantity: r.contentQuantity} : {})});

const squash = value => normalize(value).replace(/\s+/g, '').toUpperCase();
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// tracked: {model, attributes, packageQuantity, packageUnit}
// judgment (optional): {verdict, packageQuantity, packageUnit, boxCount, contentQuantity, titleSnapshot}
// Returns {group: same|other|pending|unrelated|excluded|own, quantity, unit, reason, parsed, boxCount, contentQuantity}.
// own = 自家賣場 (使用者 2026-12-13): never listed as a candidate and never compared; the caller leaves it out.
export function classifyListing(tracked, title, judgment) {
  const parsed = parseTitle(title);
  const result = (group, reason = '', quantity = parsed.quantity, unit = parsed.unit) => ({group, quantity, unit, reason, parsed});

  // 自家賣場 holds whatever the title becomes: it is our own listing.
  if (judgment?.verdict === 'own') return result('own');
  if (judgment) {
    if (judgment.titleSnapshot !== title) return result('pending', '標題已變更，請重新確認');
    if (judgment.verdict === 'not_same') return result('excluded');
    if (judgment.verdict === 'same') return result('same', '人工確認', tracked.packageQuantity, normalizeUnit(tracked.packageUnit));
    return {...result('other', '人工確認', judgment.packageQuantity, judgment.packageUnit),
      boxCount: judgment.boxCount ?? null, contentQuantity: judgment.contentQuantity ?? null};
  }

  // Without a model, or when the title names no model at all (many shops leave it out), the listing may still be the same
  // product: it waits for a person or Grok instead of being dropped as unrelated (使用者清單第 12 項).
  const model = squash(tracked.model);
  if (!model) return result('pending', '商品未設定型號，請確認是否同一商品');
  const named = (parsed.models || []).map(squash);
  const ours = found => found === model || found.startsWith(model + '-');
  if (named.length) {
    // A listing whose model merely extends ours with a suffix (1530 / 1530-0) stays in the family; anything else is a different product.
    if (!named.some(ours)) return result('unrelated');
  } else if (!new RegExp(`(?<![A-Z0-9])${escapeRegExp(model)}(?![A-Z0-9])`).test(normalize(title).toUpperCase())) {
    return result('pending', '標題沒有寫型號，請確認是否同一商品');
  }
  if (parsed.issues.length) return result('pending', parsed.issues.join('、'));
  if (!squash(parsed.model)) return result('pending', '無法辨識型號');
  if (!parsed.quantity || !parsed.unit) return result('pending', '無法辨識包裝數量');
  for (const [key, expected] of Object.entries(tracked.attributes || {})) {
    const actual = parsed.attributes[key];
    if (actual === undefined) return result('pending', `規格屬性「${key}」不明`);
    if (squash(actual) !== squash(expected)) return result('pending', `規格屬性「${key}」不同（標題為 ${actual}）`);
  }
  // Units stored before 片 and 入 were unified are compared in their current form.
  return parsed.quantity === tracked.packageQuantity && parsed.unit === normalizeUnit(tracked.packageUnit) ? result('same') : result('other');
}
