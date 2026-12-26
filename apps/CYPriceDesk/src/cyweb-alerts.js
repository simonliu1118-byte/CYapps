// CY Web 連動第二階段：通知（使用者 2026-12-13）。CY Web 的鈴鐺只提醒「哪個商品要看」，點了開價格觀測室那一件；
// 通知裡不放任何價格，比價只留在價格觀測室。每小時整點那一輪排程（V1.13.2 起；之前每 10 分鐘）把現在要看的商品整份送給 CY Web 的具名入口
// `PriceDeskNotifier.replaceAlerts`（Service Binding `CYWEB_NOTIFY`，RPC，沒有公開網址），不在清單裡的就從鈴鐺消失。
//
// 什麼時候要看：連動 CY Web 品號的商品（不含測試商品；CY Web 停用或找不到的不算），任一個有比價的平台，我的售價比
// 市場同規格中位數高 5% 以上（跟列表上紅色的差距同一條線，public/compare.js 的 isWarn；使用者 2026-12-13 改成中位數）。
// signature 是「哪幾個平台、市場中位數多少」的雜湊，CY Web 看不出價格；中位數變了，已經看過的人會再收到一次。
import {PLATFORMS} from '../public/compare.js';
import {list} from './tracking.js';

const notifier = env => env.CYWEB_NOTIFY && typeof env.CYWEB_NOTIFY.replaceAlerts === 'function' ? env.CYWEB_NOTIFY : null;

async function signatureOf(platforms) {
  // 「含換算」的中位數另外標（使用者 2026-12-13），改成或改回同規格比價時算新的一次提醒。
  const text = PLATFORMS.filter(p => platforms[p].warn).map(p => `${p}:${platforms[p].median}${platforms[p].convertedCount ? `:c${platforms[p].convertedCount}` : ''}`).join('|');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return [...digest.slice(0, 12)].map(b => b.toString(16).padStart(2, '0')).join('');
}

/** The products CY Web should remind about: [{itemNo, signature}], one per CY Web 品號. */
export async function cywebAlerts(products) {
  const alerts = [];
  for (const p of products) {
    if (!p.cywebItemNo || p.isTest || p.cyweb.status !== 'ok') continue;
    if (!PLATFORMS.some(platform => p.platforms[platform].warn)) continue;
    alerts.push({itemNo: p.cywebItemNo, signature: await signatureOf(p.platforms)});
  }
  return alerts;
}

/**
 * Sends the whole current list to CY Web. Skipped (returns null) when the binding is missing or CY Web could not be
 * read just now, so a CY Web outage never empties the bell with an incomplete list.
 */
export async function syncCywebAlerts(env) {
  const cyweb = notifier(env);
  if (!cyweb) return null;
  try {
    const products = await list(env);
    if (products.some(p => p.cywebItemNo && p.cyweb.live === false)) return null;
    return await cyweb.replaceAlerts(await cywebAlerts(products));
  } catch { return null; }
}
