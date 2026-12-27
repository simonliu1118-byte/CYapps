// 品名和標題裡「圖片看不出來、但寫得很清楚」的規格：手套尺寸、號數、長寬、碼數、重量、容量。純文字判斷，不連外。
// 只用來挑出明確不同的（我們是 M 號，標題只有 L 號）；標題沒寫、或同時寫了好幾種而包含我們的，都不算不同。
// 入數和盒數不在這裡：那是包裝，不是另一件商品（src/photo-match.js）。顏色、版本、大中小這類各家寫法不一的，交給看圖判斷。
import {normalize} from '../public/catalog-core.js';

const SIZES = ['XS', 'S', 'M', 'L', 'XL', '2XL', '3XL', '4XL'];
const SIZE = '(?:X{0,4}L|X?S|M|[2-4]XL)';
const sizeName = raw => ({XXL: '2XL', XXXL: '3XL', XXXXL: '4XL'}[raw] || raw);
const LABEL = {size: '尺寸', number: '號數', cm: '尺寸', yard: '長度', gram: '重量', ml: '容量'};
const SHOWN = {size: v => v, number: v => `${v} 號`, cm: v => `${v} 公分`, yard: v => `${v} 碼`, gram: v => `${v} 公克`, ml: v => `${v} 毫升`};
// 同一件商品常寫成 7 公分、7.5 公分或 3 吋：差 9% 以內不靠文字刪掉，交給看圖。看圖說是同一件之後再嚴格核對一次，
// 差 3% 以上（四捨五入和吋換公分的誤差以外）就請人看。
export const NEAR = 0.09, EXACT = 0.03;
const NUMBER = '\\d+(?:\\.\\d+)?';
// 30*32cm、4*4"、13cm：單位只寫在最後一個數字後面時，前面的數字也是同一個單位。
const lengths = (text, unit, factor) => [...text.matchAll(new RegExp(`(?<![\\d./])((?:${NUMBER}\\s*[*x×]\\s*)*${NUMBER})\\s*(?:${unit})`, 'gi'))]
  .flatMap(m => m[1].split(/[*x×]/i).map(n => round(Number(n) * factor)));
const round = n => Math.round(n * 100) / 100;
const values = (text, pattern, factor = 1) => [...text.matchAll(pattern)].map(m => round(Number(m[1]) * factor));

function sizesIn(text) {
  const out = [];
  // 「I-M」是品牌、「L型」「S形」是形狀、「3M」「50L」不是尺寸。
  for (const [found] of text.matchAll(new RegExp(`(?<![A-Za-z0-9&]|[A-Za-z]-|\\d )${SIZE}(?:[-~]${SIZE})*(?![A-Za-z0-9'’&型形])`, 'g'))) {
    const parts = found.split(/[-~]/).map(sizeName), [from, to] = parts.map(p => SIZES.indexOf(p));
    out.push(...(parts.length === 2 && from < to ? SIZES.slice(from, to + 1) : parts));
  }
  return out;
}

function numbersIn(text) {
  const out = [];
  // 「#1-#8」「7~12號」「1號-7號」是一段範圍。
  const rest = text.replace(/(?<!\d)#?(\d{1,2})\s*號?\s*[-~]\s*#?(\d{1,2})\s*號/g, (all, a, b) => {
    for (let n = Number(a); n <= Number(b); n++) out.push(n);
    return ' ';
  });
  return [...out, ...values(rest, /#\s?(\d{1,2})(?!\d)/g), ...values(rest, /(?<![\d.])(\d{1,2})\s*號/g)];
}

export function specsIn(raw) {
  // 品名裡的 <…> 是停售、搭配用途之類的註記，不是這件商品的規格。
  const text = normalize(raw).replace(/<[^>]*>/g, ' ').replace(/[″”]/g, '"').replace(/1\/2\s*(?=吋|")|半(?=吋)/g, '0.5');
  return {
    size: sizesIn(text), number: numbersIn(text),
    cm: [...lengths(text, 'cm|公分', 1), ...lengths(text, '吋|"|inch', 2.54)],
    yard: values(text, /(\d+(?:\.\d+)?)\s*(?:碼|y(?:d|ds)?(?![a-z]))/gi),
    gram: [...values(text, /(\d+(?:\.\d+)?)\s*(?:g(?![a-z])|公克|克)/gi), ...values(text, /(\d+(?:\.\d+)?)\s*(?:kg|公斤)/gi, 1000)],
    ml: [...values(text, /(\d+(?:\.\d+)?)\s*(?:ml|cc|毫升)/gi), ...values(text, /(\d+(?:\.\d+)?)\s*公升/g, 1000)]
  };
}

// 我們這件商品的規格：先看人填的規格屬性，那一種沒有填才從品名帶出來。
export function specsOf(product) {
  const typed = specsIn(Object.values(product.attributes || {}).join('、')), named = specsIn(product.name);
  return Object.fromEntries(Object.keys(named).map(k => [k, typed[k].length ? typed[k] : named[k]]));
}

const alike = (kind, a, b, close) => a === b || (!['size', 'number'].includes(kind) && Math.abs(a - b) <= close * Math.max(a, b));

// '' 或一句說明，例如「尺寸不同：我們是 M，標題寫 L、XL」。close = 數字差多少以內算一樣，where = 第二份文字的來源。
export function specConflict(product, text, {close = NEAR, where = '標題寫'} = {}) {
  const ours = specsOf(product), theirs = specsIn(text);
  for (const kind of Object.keys(ours)) {
    if (!ours[kind].length || !theirs[kind].length) continue;
    const found = v => theirs[kind].some(t => alike(kind, v, t, close));
    // 長寬兩個都寫了就兩個都要對得上；只寫一個，對得上一個就好。
    if (theirs[kind].length >= ours[kind].length ? ours[kind].every(found) : ours[kind].some(found)) continue;
    const show = list => [...new Set(list)].map(SHOWN[kind]).join('、');
    return `${LABEL[kind]}不同：我們是 ${show(ours[kind])}，${where} ${show(theirs[kind])}`;
  }
  return '';
}
