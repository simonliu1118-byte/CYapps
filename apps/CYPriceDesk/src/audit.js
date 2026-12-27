// Append-only audit log: the statement every write batches with its change, and GET /api/audit.
import {json} from './http.js';
import {PLATFORM_LABEL} from '../public/compare.js';

// The audit row is written in the same batch as its change. With `afterChange` it is only inserted when the
// preceding revision-guarded statement really changed a row.
export const auditStmt = (DB, actor, now, action, entityId, before, after, afterChange = false) => DB.prepare(
  `INSERT INTO audit_log (at,actor_employee_id,actor_name,action,entity_id,before_json,after_json) SELECT ?,?,?,?,?,?,?${afterChange ? ' WHERE changes() > 0' : ''}`
).bind(now, actor.employeeId, actor.displayName, action, entityId, before && JSON.stringify(before), after && JSON.stringify(after));

const VERDICT = {same: '同規格', other_package: '其他包裝', not_same: '不是同一商品', own: '自家賣場'};
const MATCH = {same: '同一件', different: '不同', unclear: '看不出來'}, MATCH_MODE = {off: '關閉', trial: '試跑', on: '全部商品'};
const SETTING_LABEL = {auditYearsAfterPurge: '商品永久刪除後操作紀錄保留（年）', priceDetailDays: '歷史價格逐筆保留（天）'};
const shorten = text => !text ? '' : text.length > 60 ? text.slice(0, 60) + '…' : text;

function detailOf(action, before, after) {
  const record = after || before;
  if (action==='grok.review' && after?.name) return `${after.name} · ${PLATFORM_LABEL[after.source] || after.source} · 採用 ${VERDICT[after.verdict] || after.verdict} · ${after.title}`;
  if (action.startsWith('grok.')) return ({create:'建立任務',stop:'停止判讀',discard_judge:after.taskId ? '刪除判讀批次' : '清除全部判讀批次',dispatch:after.status === 'sent' ? '派工已送出' : '派工失敗',claim:'領取任務',progress:'平台進度',draft:'回填建檔',results:'回填判讀',questions:'提出問題',answer:'回答問題',review:'採用判讀',expired:'條件已過期',recheck:'要求再查',discard:'捨棄補完',resend:'重送任務'}[action.slice(5)] || action) + ' · Grok';
  if (action==='candidate.clear_pending') return `${after.name} · 清除 ${after.count} 筆待確認候選`;
  // Older rows only kept the listing link, which can be 800 characters; show its start instead (清單第 24 項).
  if (action==='candidate.delete') return [record.name, PLATFORM_LABEL[record.source]||record.source, record.title || shorten(record.listingKey)].filter(Boolean).join(' · ');
  if (action==='tracked.restore') return `${record.name}（${record.model || '未設定型號'}）· 從垃圾桶救回，維持停用`;
  if (action==='tracked.purge') return `${before.name}（${before.model || '未設定型號'}）· ${after?.reason === 'expired' ? '垃圾桶 30 天到期自動清除' : after?.reason === 'test' ? '管理員清除全部測試商品' : '管理員從垃圾桶永久刪除'}`;
  if (action==='price.confirm' || action==='price.unconfirm') return `${record.name} · ${PLATFORM_LABEL[record.source] || record.source} · ${action==='price.confirm' ? '確認價格是真的' : '取消價格確認'} ${record.price} · ${record.title}`;
  if (action==='page_check.set' || action==='page_check.delete') {
    const what = action==='page_check.delete' ? '取消頁面核對價' : record.available ? `頁面核對價 ${record.price}（${record.checkedOn}，查價結果 ${record.searchPrice ?? '—'}）` : `頁面上已沒有這個選項（${record.checkedOn}）`;
    return `${record.name} · ${PLATFORM_LABEL[record.source] || record.source} · ${what} · ${record.title}`;
  }
  if (action==='settings.update') return Object.entries(after || {}).map(([k, v]) => `${SETTING_LABEL[k] || k}：${before?.[k] ?? '預設'} → ${v}`).join('；');
  if (action==='retention.run') return `每日整理：刪除 ${after.auditDeleted} 筆到期操作紀錄，${after.pricesSummarized} 筆歷史價格併成 ${after.summaryRows} 筆每日摘要`;
  if (action==='listing.rekey') return `飛比連結改用商品編號：${after.changed} 筆`;
  if (action==='match.save') return `${after.name} · 看了 ${after.answers.length} 筆：${after.answers.map(a => `${MATCH[a.verdict]}${a.confident ? '' : '（沒把握）'} ${shorten(a.title)}`).join('；')}`;
  if (action==='match.link') return after.connected ? '已連接 Offhand' : '已中斷 Offhand';
  if (action==='match.settings') return `${MATCH_MODE[after.mode]} · 由 ${after.agent} 看圖 · 試跑 ${after.trial} 件（原本 ${MATCH_MODE[before.mode]}、${before.agent}、${before.trial} 件）`;
  if (action.startsWith('tracked.') && action !== 'tracked.price') return `${record.name}（${record.model || '未設定型號'}）`;
  if (action === 'tracked.price') return `${record.name} · ${PLATFORM_LABEL[record.platform]}：${before?.myPrice ?? '未設定'} → ${after.myPrice ?? '停止比價'}`;
  if (action.startsWith('manual.')) return `${record.name} · ${PLATFORM_LABEL[record.platform]} · ${record.price}${record.seller ? ` · ${record.seller}` : ''}`;
  if (action.startsWith('own_store.')) return `${PLATFORM_LABEL[record.source] || record.source} · ${action === 'own_store.create' ? '加入' : '移出'}自家賣場：${record.name}${record.match === 'contains' ? '（名稱包含就算）' : ''}`;
  if (action === 'judgment.carry') return `${after.name} · 賣場連結變了，沿用原本的${[after.judgments && `判斷 ${after.judgments} 筆`, after.checks && `頁面核對價 ${after.checks} 筆`, after.prices && `價格確認 ${after.prices} 筆`].filter(Boolean).join('、')}${after.items.length ? `：${after.items.map(i => `${VERDICT[i.verdict]} ${shorten(i.title)}`).join('；')}` : ''}`;
  if (action === 'judgment.update') return `${record.name} · ${PLATFORM_LABEL[record.source]} · ${VERDICT[record.verdict]}${record.boxCount ? `（${record.boxCount} 盒${record.contentQuantity ? `×${record.contentQuantity}` : ''}）` : ''} · ${record.title}`;
  if (action === 'judgment.delete' && record.verdict === 'own') return `${record.name} · ${PLATFORM_LABEL[record.source]} · 不再當成自家賣場 · ${record.title}`;
  if (action === 'judgment.delete') return `${record.name} · ${PLATFORM_LABEL[record.source]} · 恢復 ${record.title}`;
  return [PLATFORM_LABEL[record.source] || record.source, record.model, record.listingKey].filter(Boolean).join(' · ');   // classification.*
}

export async function handleAuditApi(request, env, url) {
  if (url.pathname !== '/api/audit' || request.method !== 'GET') return null;
  const limit = Math.min(Math.max(Math.trunc(Number(url.searchParams.get('limit'))) || 50, 1), 200);
  const rows = (await env.DB.prepare('SELECT * FROM audit_log ORDER BY at DESC, id DESC LIMIT ?').bind(limit).all()).results;
  return json({entries: rows.map(row => ({
    id: row.id, at: row.at, actor: row.actor_name, action: row.action,
    detail: detailOf(row.action, row.before_json && JSON.parse(row.before_json), row.after_json && JSON.parse(row.after_json))
  }))});
}
