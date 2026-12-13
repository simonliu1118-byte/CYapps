// 資料庫 page (管理員 only, 待改清單第 11 項): how big the database is and which tables hold what, the two retention
// periods, and the one-off tidy-up of 飛比 redirect links into product ids (the count is shown before it runs, §11.3).
import {$, api, esc, showError, toast} from './ui.js';

const TABLE_LABEL = {
  tracked_products: '追蹤商品', tracked_runs: '查價批次', latest_candidates: '最新查價結果', price_observations: '歷史價格',
  group_summaries: '分組摘要', listing_judgments: '商品判讀', listing_classifications: '商品分類', manual_comparisons: '手動比價',
  my_price_changes: '售價紀錄', price_confirmations: '已確認的規格價', grok_tasks: 'Grok 任務', grok_task_items: 'Grok 任務明細',
  grok_questions: 'Grok 問題', audit_log: '操作紀錄', search_cache: '查價暫存', app_settings: '設定', upstream_state: '來源狀態'
};
let info = null;

const size = bytes => bytes == null ? '無法取得' : bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(1)} MB`;

async function loadDatabase() {
  $('db-body').innerHTML = '<p class="muted loading">載入中…</p>';
  try { info = await api('GET', '/api/admin/database'); render(); }
  catch (error) { $('db-body').innerHTML = `<div class="notice error">${esc(error.message)}</div>`; }
}

function render() {
  const over = info.sizeBytes != null && info.sizeBytes > info.warnBytes;
  const rules = info.settingRules;
  $('db-body').innerHTML = `
    <section class="panel"><div class="panel-head"><h2>資料庫大小</h2></div>
      <p class="db-size"><strong>${size(info.sizeBytes)}</strong> <span class="muted">超過 1 GB 會在這裡提醒</span></p>
      ${over ? '<div class="notice warning">資料庫已超過 1 GB，可以考慮縮短下面的保留期限。</div>' : ''}
      <div class="table-wrap"><table class="data-table db-tables"><thead><tr><th>資料</th><th class="num">筆數</th></tr></thead><tbody>
        ${info.tables.map(t => `<tr><td data-mobile-label="資料">${esc(TABLE_LABEL[t.name] || t.name)}</td><td class="num" data-mobile-label="筆數">${t.rows.toLocaleString()}</td></tr>`).join('')}
      </tbody></table></div></section>
    <section class="panel"><div class="panel-head"><h2>保留期限</h2></div>
      <form id="db-settings" class="form-grid">
        ${Object.entries(rules).map(([key, r]) => `<label>${esc(r.label)}<input name="${key}" type="number" inputmode="numeric" min="${r.min}" max="${r.max}" step="1" value="${info.settings[key]}" required><small class="muted">${r.min} 到 ${r.max}，預設 ${r.default}</small></label>`).join('')}
        <p class="wide muted">商品還在（包括在垃圾桶裡）的操作紀錄、和商品無關的操作紀錄（登入、設定）都永久保留。每天凌晨 3 點到 5 點自動整理一次。</p>
        <div id="db-settings-error" class="form-error wide" role="alert" hidden></div>
        <div class="wide"><button class="btn primary" type="submit">儲存</button></div>
      </form></section>
    <section class="panel"><div class="panel-head"><h2>整理蝦皮、酷澎連結</h2></div>
      ${info.rekey.links
        ? `<p>舊的查價紀錄用很長的飛比轉址網址當商品代號。整理後改用蝦皮、酷澎的商品編號，資料庫會變小，判讀也不會因為轉址網址改變而失效。</p>
           <p>要整理 <strong>${info.rekey.links.toLocaleString()}</strong> 個連結，共 <strong>${info.rekey.rows.toLocaleString()}</strong> 筆紀錄。</p>
           <div id="db-rekey-error" class="form-error" role="alert" hidden></div>
           <button class="btn" id="db-rekey" type="button">整理這 ${info.rekey.links.toLocaleString()} 個連結</button>`
        : '<p class="muted">沒有需要整理的連結。</p>'}
    </section>`;
}

$('db-body').addEventListener('submit', async e => {
  if (e.target.id !== 'db-settings') return;
  e.preventDefault();
  const form = e.target, button = form.querySelector('button[type=submit]');
  button.disabled = true;
  try {
    const body = Object.fromEntries(Object.keys(info.settingRules).map(k => [k, Number(form.elements[k].value)]));
    await api('PUT', '/api/admin/settings', body);
    toast('已儲存保留期限');
    await loadDatabase();
  } catch (error) { showError('db-settings-error', error); }
  finally { button.disabled = false; }
});

$('db-body').addEventListener('click', async e => {
  const button = e.target.closest('#db-rekey');
  if (!button) return;
  if (!confirm(`確定整理 ${info.rekey.links} 個連結（${info.rekey.rows} 筆紀錄）？整理後不能改回原來的轉址網址。`)) return;
  button.disabled = true;
  try {
    const {rows} = await api('POST', '/api/admin/rekey', {expectedLinks: info.rekey.links});
    toast(`已整理 ${rows} 筆紀錄`);
    await loadDatabase();
  } catch (error) { showError('db-rekey-error', error); button.disabled = false; }
});

const route = () => { if (location.hash === '#database') loadDatabase(); };
window.addEventListener('hashchange', route);
route();
