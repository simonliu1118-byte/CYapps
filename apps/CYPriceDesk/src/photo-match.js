// 看圖判斷（使用者 2026-12-28 的新流程）：文字只刪掉明顯不同的，其他由 GPT 拿 CY Web 商品照和賣場圖比。
// GPT 的回答存在 listing_matches，這裡決定每一筆賣場落在哪一組；人的判斷永遠優先。
// 預設關閉（app_settings 的 photo_matching），而且只用在 CY Web 已經有商品照的商品；其他商品照原本的規則分組。
// 這裡不連外，也不寫資料：誰去問 GPT、怎麼收答案是另一支程式的事。
import {classifyListing, groupListing, normalizeUnit} from './grouping.js';
import {EXACT, specConflict} from './specs.js';
import {contentOf} from '../public/compare.js';
import {normalize} from '../public/catalog-core.js';

// off（沒有設定也是）：不啟用；trial：只有 TRIAL_SETTING 列的商品（JSON 商品 id 陣列）；on：每一件有商品照的商品。
export const PHOTO_SETTING = 'photo_matching', TRIAL_SETTING = 'photo_matching_trial';
export const matchKey = (source, key) => `${source}\u001f${key}`;

// 我們這一邊的標準：品名、型號、規格或包裝改了，舊的看圖結果就不能再用。
export const standardOf = product => JSON.stringify([product.name, product.model, product.attributes, product.packageQuantity, product.packageUnit]);

export async function photoSetting(DB) {
  const rows = (await DB.prepare('SELECT key, value FROM app_settings WHERE key IN (?,?)').bind(PHOTO_SETTING, TRIAL_SETTING).all()).results;
  const value = key => rows.find(r => r.key === key)?.value;
  return {mode: ['trial', 'on'].includes(value(PHOTO_SETTING)) ? value(PHOTO_SETTING) : 'off', trial: JSON.parse(value(TRIAL_SETTING) || '[]')};
}
export const inPhotoFlow = (setting, productId) => setting.mode === 'on' || setting.mode === 'trial' && setting.trial.includes(productId);

// null = 這件商品不走看圖判斷；否則是這件商品目前存著的看圖結果。沒有商品照的商品連設定都不用讀。
export async function photoMatches(DB, productId, photoId) {
  if (!photoId) return null;
  if (!inPhotoFlow(await photoSetting(DB), productId)) return null;
  const rows = (await DB.prepare('SELECT * FROM listing_matches WHERE product_id=?').bind(productId).all()).results;
  return {photoId, byListing: new Map(rows.map(r => [matchKey(r.source, r.listing_key), r]))};
}

// 圖片、標題、我們的商品照或我們的規格有一樣變了，就要重看。
export const isCurrent = (match, product, listing, photoId) => match.title_snapshot === listing.title && match.image_snapshot === listing.image
  && match.photo_id === photoId && match.standard_snapshot === standardOf(product);

// 交得出去給 GPT 看的圖片網址。
const PICTURE = /^https:\/\/[^\s"<>]{1,1500}$/;

// 標題裡緊接著我們包裝單位的數字，例如單位是盒時「6盒」「*10盒」→ [6]、[10]。「100片/盒」沒有數字，不算。
function packsInTitle(title, unit) {
  const wanted = normalizeUnit(unit);
  return [...normalize(title).matchAll(/(\d{1,4})\s*([\u4e00-\u9fff]|[A-Za-z]+)/g)]
    .filter(m => normalizeUnit(m[2]) === wanted).map(m => Number(m[1]));
}

// GPT 有把握說是同一件商品之後，數量和規格由程式再核對一次。
function samePicture(product, listing, match, base) {
  const unit = normalizeUnit(product.packageUnit), as = (group, reason, more = {}) => ({...base, group, reason, ...more});
  const size = specConflict(product, listing.title, {close: EXACT}) || specConflict(product, match.spec, {close: EXACT, where: '看圖讀到'});
  if (size) return as('pending', `圖片看起來是同一件，但${size}`);

  const written = packsInTitle(listing.title, product.packageUnit), packs = match.units;
  // 沒讀到數量：我們就是賣一個、標題也沒寫好幾個時，當成一個；其他的請人看。
  if (packs === null && (product.packageQuantity !== 1 || written.some(n => n !== 1))) return as('pending', '圖片看起來是同一件，但看不出這個價格是幾個');
  const count = packs ?? 1;
  if (written.length && !written.includes(count)) {
    return as('pending', `圖片看起來是同一件，但標題寫 ${[...new Set(written)].join('、')} ${product.packageUnit}，看圖讀到 ${count} ${product.packageUnit}`);
  }
  const ours = contentOf(product, {named: true}), content = match.content;
  const otherContent = Boolean(ours && content && content !== ours.quantity);
  if (count === product.packageQuantity && !otherContent) return as('same', '看圖確認是同一件', {quantity: product.packageQuantity, unit});
  return as('other', '看圖確認是同一件，包裝不同', {quantity: count, unit, boxCount: count, contentQuantity: content ?? null});
}

// 一筆賣場的分組。matches = photoMatches 的結果；null 或有人判斷過時就是原本的 groupListing。
// 多一組 waiting：文字沒有明顯不同，還沒有（或要重新）看圖，不計入比價，也不算待確認。
export function groupCandidate(product, listing, judgment, flags = {}, matches = null) {
  if (judgment || !matches) return groupListing(product, listing.title, judgment, flags);
  const text = classifyListing(product, listing.title), base = {...text, flags, reason: ''};
  const as = (group, reason) => ({...base, group, reason});
  if (text.group === 'unrelated') return as('unrelated', '標題寫的型號不同');
  const conflict = specConflict(product, listing.title);
  if (conflict) return as('unrelated', conflict);
  if (!PICTURE.test(listing.image ?? '')) return as('pending', '賣場沒有圖片可以比對，請確認是否同一商品');

  const match = matches.byListing.get(matchKey(listing.source, listing.key));
  if (!match || !isCurrent(match, product, listing, matches.photoId)) return as('waiting', '等看圖判斷');
  const why = match.reason ? `：${match.reason}` : '';
  if (match.verdict === 'different' && match.confident) return as('unrelated', `看圖判斷不是同一件${why}`);
  if (match.verdict !== 'same' || !match.confident) return as('pending', `看圖還不能確定${why}`);
  const result = samePicture(product, listing, match, base);
  if (result.group === 'pending') return result;
  // 看過圖就不必再管搜尋字寬不寬；以前人判斷過卻分不出是哪一筆、或可能是自己賣場的，還是要問人。
  const ask = [flags.recheck && '同標題的賣場以前判斷過，這次分不出是不是同一筆，請再確認', flags.maybeOwn && '可能是自己的賣場（價格和我們的酷澎價一樣）'].filter(Boolean);
  return ask.length ? {...result, group: 'pending', reason: ask.join('；')} : result;
}
