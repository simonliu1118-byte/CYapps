// Signed-in user, the 操作紀錄 page and the initial 待確認 badge.
import {displayTime} from './core.js';
import {$, api, esc} from './ui.js';
import {loadPending} from './pending.js';

const ACTION_LABELS = {'classification.update': '設定規格', 'classification.delete': '清除規格', 'tracked.create': '追蹤新增', 'tracked.update': '追蹤修改', 'tracked.delete': '刪除追蹤商品', 'tracked.restore': '從垃圾桶救回', 'tracked.purge': '永久刪除', 'tracked.price': '調整售價', 'tracked.run': '立即查價',
  'manual.create': '手動比價新增', 'manual.update': '手動比價修改', 'manual.delete': '手動比價刪除', 'judgment.update': '判斷', 'judgment.delete': '恢復判斷',
  'candidate.delete':'刪除當輪候選','candidate.clear_pending':'清除全部待確認','grok.dispatch':'Grok 派工結果','grok.create':'Grok 派工','grok.stop':'停止 Grok 判讀','grok.discard_judge':'刪除 Grok 判讀批次','grok.claim':'Grok 領取','grok.progress':'Grok 進度',
  'grok.draft':'Grok 補完','grok.results':'Grok 判讀','grok.questions':'Grok 提問','grok.answer':'回答 Grok',
  'grok.review':'複審 Grok 判讀','price.confirm':'確認規格價','price.unconfirm':'取消價格確認','page_check.set':'記錄頁面價','page_check.delete':'取消頁面價','settings.update':'修改保留期限','retention.run':'每日整理','listing.rekey':'整理飛比連結','grok.expired':'Grok 過期','grok.recheck':'Grok 再查','grok.discard':'捨棄補完','grok.resend':'重送 Grok'};

const ROLE_LABELS = {SUPER_ADMIN: '超級管理員', ADMIN: '管理員', USER: '一般使用者'};

async function loadAudit() {
  $('audit-list').innerHTML = '<p class="muted">載入中…</p>';
  try {
    const {entries} = await api('GET', '/api/audit?limit=100');
    $('audit-list').innerHTML = entries.length
      ? `<div class="table-wrap"><table class="data-table wide audit-table"><thead><tr><th>時間</th><th>操作者</th><th>動作</th><th>內容</th></tr></thead><tbody>${entries.map(x => `<tr><td class="audit-time">${esc(displayTime(x.at))}</td><td class="audit-actor">${esc(x.actor)}</td><td class="audit-action"><span class="chip">${esc(ACTION_LABELS[x.action] || x.action)}</span></td><td class="audit-detail">${esc(x.detail)}</td></tr>`).join('')}</tbody></table></div>`
      : '<div class="empty"><strong>尚無操作紀錄</strong></div>';
  } catch (error) { $('audit-list').innerHTML = `<div class="notice error">${esc(error.message)}</div>`; }
}
const route = () => { if (location.hash === '#audit') loadAudit(); };
window.addEventListener('hashchange', route);
route();

(async () => {
  try {
    const me = await api('GET', '/api/me');
    const name = me.displayName || me.employeeNo;
    document.querySelectorAll('[data-user-name]').forEach(x => { x.textContent = name; });
    document.querySelectorAll('[data-user-avatar]').forEach(x => { x.textContent = [...name][0] || ''; });
    // Same person button as CY Web: role under the name, gold for 超級管理員, copper for 管理員.
    const role = ROLE_LABELS[me.workspaceRole] ? me.workspaceRole : 'USER';
    document.querySelectorAll('[data-user-role]').forEach(x => { x.textContent = ROLE_LABELS[role]; });
    $('account').dataset.role = role;
    await loadPending();
  } catch { /* api() already sends the browser back to / on 401 (the Worker then starts the CY Web sign-in) */ }
})();
