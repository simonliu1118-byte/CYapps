// 查價用的搜尋字（V1.14.0）。先用完整品名找；飛比／momo 對太完整的品名常回「沒有結果」，那時才拿掉號數、尺寸、顏色、
// 入數、版本再找一次。放寬後找到的賣場只能當線索：款式和規格都沒有比對過，一律待確認（見 grouping.js 的 wide）。
// 商品自己填的 momo／飛比關鍵字照原樣使用，不加工也不放寬。

// 我們寫在品名最前面的記號：(掛)、(護)、(單)。轉成關鍵字後變成開頭單獨的一個字，外面的賣場不會這樣寫。
const OWN_MARK = /^[(（]([掛護單])[)）]/;

export function fullKeyword(product) {
  const mark = String(product.name ?? '').trim().match(OWN_MARK)?.[1];
  const keyword = String(product.keyword ?? '').trim();
  const rest = mark && keyword.startsWith(mark + ' ') ? keyword.slice(2).trim() : keyword;
  return [...rest].length >= 2 ? rest : keyword;
}

/** An override wins; otherwise the shared keyword is used. shopee and coupang share the Feebee query. */
export const effectiveKeywords = p => ({momo: p.momoKeyword || fullKeyword(p), feebee: p.feebeeKeyword || fullKeyword(p)});

const NUM = '\\d+(?:\\.\\d+)?';
const LENGTH = '(?:cm|mm|公分|公釐|吋|寸|尺|inch|y|yd|碼|m|"|”|″|\')';
const COLOURS = '黑|白|紅|黃|藍|綠|紫|粉|灰|橘|銀|金|咖啡|膚|粉紅|淺藍|深藍|湖水綠|透明';
const token = pattern => new RegExp(`(?<=^|\\s)(?:${pattern})(?=\\s|$)`, 'gi');
const DROPS = [
  [/#\s*\d+[一-龥]{0,2}(?=\s|$)|#\s*\d+/g, ' '],                                   // #9、#5大角
  [/(?<![A-Z0-9])No\.?\s*\d+(?![A-Z0-9-])|\d+\s*號/gi, ' '],                       // No.9、9號
  [new RegExp(`(?:厚|高|薄)?(?:[A-Z]?-)?${NUM}\\s*${LENGTH}?(?:\\s*[*x×]\\s*${NUM}\\s*${LENGTH}?)+(?![A-Z0-9])`, 'gi'), ' '],   // 30*32cm、13cm*100y
  [new RegExp(`(?:厚|高|薄)?(?:[A-Z]?-)?${NUM}\\s*(?:${LENGTH}|ml|毫升|kg|公斤|g|公克|斤)(?![A-Z0-9])(?:/\\S*)?`, 'gi'), ' '],   // 7cm、A-3g、450ml
  [token(`${NUM}\\s*(?:入|片|張|支|枚|粒|捲|卷|個|盒|貼|格|包|組|件|條|顆)入?`), ' '], [/一套\d+幅|(?<=[一-龥])\d+入(?=\s|$)/g, ' '],   // 100入、一套4幅
  [token('XXXL|XXL|XL|L|M|S|特大|加大|極大|極加大|大|中|小|薄|厚|胖|短|長'), ' '],
  [token(`(?:${COLOURS})色?`), ' '], [new RegExp(`-(?:${COLOURS})色?(?=\\s|$)`, 'g'), ' '],   // 洞巾-粉
  [token('\\S*(?:平裝|精裝)\\S*|\\S{0,8}(?:版|修訂本|新增本)|上(?:中)?下冊'), ' '],          // 書的版本、裝訂
  [/(?<=[一-龥])[A-Z][A-Z-]{3,}(?=\s|$)/gi, ' ']                                   // 和豐SIFOTEC → 和豐
];

/** Wider words to try when the full name finds nothing, or '' when there is nothing sensible to drop. */
export function wideKeyword(keyword) {
  // 3M 是廠牌，不是三公尺：先換成記號，拿完再換回來。
  let words = String(keyword ?? '').normalize('NFKC').replace(/(?<![A-Z0-9.])3M(?![A-Z0-9])/g, '\u0001');
  for (const [pattern, by] of DROPS) words = words.replace(pattern, by);
  words = words.replaceAll('\u0001', '3M');
  words = words.split(/\s+/).map(w => w.replace(/^[-/,、]+|[-/,、]+$/g, '')).filter(Boolean).join(' ');
  const same = words === String(keyword ?? '').normalize('NFKC').split(/\s+/).filter(Boolean).join(' ');
  return same || (words.match(/[一-龥]/g) || []).length < 2 ? '' : words;
}

/** The wider words per upstream; '' where the product has its own keyword for that upstream. */
export const wideKeywords = p => {
  const wide = wideKeyword(fullKeyword(p));
  return {momo: p.momoKeyword ? '' : wide, feebee: p.feebeeKeyword ? '' : wide};
};
